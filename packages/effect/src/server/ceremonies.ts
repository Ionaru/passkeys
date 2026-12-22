import type {
  AuthenticationOptions,
  PasskeyChallenge,
  RegistrationOptions,
} from '@ionaru/passkeys/api';
import {
  type ChallengeEntry,
  type ChallengeExpectations,
  type ChallengePurpose,
  challengeTimeToLiveMilliseconds,
  checkChallenge,
  createAuthenticationOptions,
  createRegistrationOptions,
  type IssuedChallenge,
  userHandleFromUserId,
  verifyAuthentication,
  verifyRegistration,
} from '@ionaru/passkeys/server';
import { Clock, Effect, Option } from 'effect';

import {
  PasskeyAlreadyRegistered,
  PasskeyChallengeInvalid,
  PasskeyLastCredential,
  PasskeyUnknownCredential,
  PasskeyVerificationFailed,
} from '../api/errors.ts';
import type {
  AuthenticationChallenge,
  AuthenticationResponse,
  Passkey,
  RegistrationChallenge,
  RegistrationResponse,
} from '../api/schemas.ts';
import { attempt, refuse } from './attempt.ts';
import { PasskeyChallenges } from './challenges.ts';
import { PasskeyConfig } from './config.ts';
import {
  CreatePasskeyResult,
  DeletePasskeyResult,
  PasskeyStore,
  type StoredPasskey,
  type VerifiedPasskey,
} from './store.ts';
import { PasskeyUnitOfWork } from './unit-of-work.ts';

/** Who creates an account. */
export interface NewAccount {
  /**
   * The ID of the new account. Must be new, never the ID of an existing account, and opaque: the authenticator stores it
   * in readable form. At most 64 bytes, for example from `crypto.randomUUID()`.
   */
  readonly userId: string;
  /** The name authenticators show for the account. Not blank. Limit its length too: the challenge store keeps it. */
  readonly username: string;
}

/** What finishing a ceremony needs from the browser. */
export interface FinishInput<Response> {
  /** The ID that came with the options. */
  readonly challengeId: string;
  /** The browser's response. */
  readonly response: Response;
}

/**
 * A verified registration. Nothing is stored yet: the host creates the account and stores the passkey, both or neither.
 */
export interface VerifiedRegistration extends NewAccount {
  /** The account's first passkey. */
  readonly passkey: VerifiedPasskey;
}

/** A passkey that was just removed. */
export interface RemovedPasskey {
  readonly userId: string;
  readonly credentialId: string;
}

/** The passkey as its owner sees it: without the key, the counter and the user ID. */
export const toPasskey = (stored: StoredPasskey): Passkey => ({
  credentialId: stored.credentialId,
  name: stored.name,
  createdAt: stored.createdAt,
  lastUsedAt: stored.lastUsedAt,
  backedUp: stored.backedUp,
});

/** What `crypto.randomUUID()` returns. */
const challengeIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

const putChallenge = <Options extends RegistrationOptions | AuthenticationOptions>(
  options: Options,
  toEntry: (issued: IssuedChallenge) => ChallengeEntry,
): Effect.Effect<PasskeyChallenge<Options>, never, PasskeyChallenges> =>
  Effect.gen(function* () {
    const challenges = yield* PasskeyChallenges;
    const now = yield* Clock.currentTimeMillis;
    const challengeId = crypto.randomUUID();
    yield* challenges.put(
      challengeId,
      toEntry({
        challenge: options.challenge,
        expiresAt: now + challengeTimeToLiveMilliseconds,
      }),
    );
    return { challengeId, options };
  });

/** Uses up a challenge. The store deletes what it finds, so it only sees IDs that `putChallenge` can have given it. */
const takeChallenge = <Purpose extends ChallengePurpose>(
  challengeId: unknown,
  purpose: Purpose,
  toExpectation: (now: number) => ChallengeExpectations[Purpose],
): Effect.Effect<
  Extract<ChallengeEntry, { readonly purpose: Purpose }>,
  PasskeyChallengeInvalid,
  PasskeyChallenges
> =>
  Effect.gen(function* () {
    if (typeof challengeId !== 'string' || !challengeIdPattern.test(challengeId)) {
      return yield* Effect.fail(new PasskeyChallengeInvalid());
    }
    const challenges = yield* PasskeyChallenges;
    const entry = yield* challenges.take(challengeId);
    const now = yield* Clock.currentTimeMillis;
    return yield* attempt(
      () => checkChallenge(Option.getOrNull(entry), purpose, toExpectation(now)),
      () => new PasskeyChallengeInvalid(),
    );
  });

/** Verifies a new passkey and gives it the fields the host stores. */
const verifyNewPasskey = (
  response: RegistrationResponse,
  issued: { readonly challenge: string; readonly userId: string },
  name?: string,
): Effect.Effect<VerifiedPasskey, PasskeyVerificationFailed, PasskeyConfig> =>
  Effect.gen(function* () {
    const config = yield* PasskeyConfig;
    const { userHandle: _derivedFromUserId, ...credential } = yield* attempt(
      () =>
        verifyRegistration(config, {
          response,
          expectedChallenge: issued.challenge,
          userId: issued.userId,
        }),
      () => new PasskeyVerificationFailed(),
    );
    const now = yield* Clock.currentTimeMillis;
    return {
      userId: issued.userId,
      ...credential,
      name: name?.trim() || (config.defaultPasskeyName ?? 'Passkey'),
      createdAt: now,
      lastUsedAt: null,
    };
  });

/**
 * Refuses a credential ID that any user already has. The client chooses the ID, so storing it unchecked could replace
 * someone else's passkey. The store has the final say, because two registrations can pass this check together.
 */
const assertNewCredential = (
  credentialId: string,
): Effect.Effect<void, PasskeyAlreadyRegistered, PasskeyStore> =>
  Effect.gen(function* () {
    const store = yield* PasskeyStore;
    if (Option.isSome(yield* store.findPasskey(credentialId))) {
      return yield* Effect.fail(new PasskeyAlreadyRegistered());
    }
  });

const unexpectedAnswer = (
  method: string,
  expected: string,
  answer: unknown,
): Effect.Effect<never> =>
  Effect.die(new Error(`PasskeyStore.${method} must answer ${expected}, got "${String(answer)}"`));

/**
 * Starts creating an account. Dies with a `TypeError` when the user ID is empty or longer than 64 bytes, or the username
 * is blank: check what the client sent first.
 */
export const beginRegistration = (
  account: NewAccount,
): Effect.Effect<RegistrationChallenge, never, PasskeyConfig | PasskeyChallenges> =>
  Effect.gen(function* () {
    const { userId, username } = account;
    const config = yield* PasskeyConfig;
    const options = yield* Effect.promise(() =>
      createRegistrationOptions(config, { userId, username }),
    );
    return yield* putChallenge(options, (issued) => ({
      ...issued,
      purpose: 'register',
      userId,
      username,
    }));
  });

/**
 * Verifies the first passkey of a new account and stores nothing. The host stores it together with the account, under a
 * unique credential ID, and must fail when that ID is a duplicate.
 */
export const finishRegistration = (
  input: FinishInput<RegistrationResponse>,
): Effect.Effect<
  VerifiedRegistration,
  PasskeyChallengeInvalid | PasskeyVerificationFailed | PasskeyAlreadyRegistered,
  PasskeyConfig | PasskeyChallenges | PasskeyStore
> =>
  Effect.gen(function* () {
    const entry = yield* takeChallenge(input.challengeId, 'register', (now) => ({ now }));
    const passkey = yield* verifyNewPasskey(input.response, entry);
    yield* assertNewCredential(passkey.credentialId);
    return { userId: entry.userId, username: entry.username, passkey };
  });

/** Starts a sign-in with any passkey of this site. */
export const beginAuthentication = (): Effect.Effect<
  AuthenticationChallenge,
  never,
  PasskeyConfig | PasskeyChallenges
> =>
  Effect.gen(function* () {
    const config = yield* PasskeyConfig;
    const options = yield* Effect.promise(() => createAuthenticationOptions(config));
    return yield* putChallenge(options, (issued) => ({ ...issued, purpose: 'authenticate' }));
  });

/**
 * Verifies a sign-in. Storing the new counter and `onAuthenticated` run in one unit of work of the passkey's user. The
 * result or failure of `onAuthenticated` is returned.
 *
 * It gets the passkey as this sign-in leaves it. `counter` and `lastUsedAt` are stored already. `backedUp` is not, and
 * can change over the life of a passkey: a host that shows it can store it here.
 */
export const finishAuthentication = <Success, Failure, Requirements>(
  input: FinishInput<AuthenticationResponse>,
  onAuthenticated: (passkey: VerifiedPasskey) => Effect.Effect<Success, Failure, Requirements>,
): Effect.Effect<
  Success,
  Failure | PasskeyChallengeInvalid | PasskeyVerificationFailed | PasskeyUnknownCredential,
  Requirements | PasskeyConfig | PasskeyChallenges | PasskeyStore | PasskeyUnitOfWork
> =>
  Effect.gen(function* () {
    const config = yield* PasskeyConfig;
    const store = yield* PasskeyStore;
    const unitOfWork = yield* PasskeyUnitOfWork;
    const { response } = input;
    const { challenge } = yield* takeChallenge(input.challengeId, 'authenticate', (now) => ({
      now,
    }));
    // Core checks this too, but only after the lookup by `id`.
    if (response.rawId !== response.id) {
      return yield* refuse(
        new PasskeyVerificationFailed(),
        'The rawId of the response is not its id',
      );
    }
    const found = yield* store.findPasskey(response.id);
    if (Option.isNone(found)) {
      return yield* Effect.fail(new PasskeyUnknownCredential());
    }
    const stored = found.value;
    const { newCounter, userVerified, backedUp } = yield* attempt(
      () =>
        verifyAuthentication(config, {
          response,
          expectedChallenge: challenge,
          passkey: { ...stored, userHandle: userHandleFromUserId(stored.userId) },
        }),
      () => new PasskeyVerificationFailed(),
    );
    const now = yield* Clock.currentTimeMillis;
    return yield* unitOfWork.run(
      stored.userId,
      Effect.gen(function* () {
        const updated: unknown = yield* store.updateCounter(
          stored.userId,
          stored.credentialId,
          stored.counter,
          newCounter,
          now,
        );
        if (typeof updated !== 'boolean') {
          return yield* unexpectedAnswer('updateCounter', 'true or false', updated);
        }
        if (!updated) {
          return yield* refuse(
            new PasskeyVerificationFailed(),
            'Another sign-in changed the counter, or the passkey was removed',
          );
        }
        return yield* onAuthenticated({
          ...stored,
          counter: newCounter,
          lastUsedAt: now,
          backedUp,
          userVerified,
        });
      }),
    );
  });

/** Starts adding a passkey to the account of a signed-in user. Dies when that user does not exist. */
export const beginAddPasskey = (
  userId: string,
): Effect.Effect<RegistrationChallenge, never, PasskeyConfig | PasskeyChallenges | PasskeyStore> =>
  Effect.gen(function* () {
    const config = yield* PasskeyConfig;
    const store = yield* PasskeyStore;
    const username = yield* store.findUsername(userId);
    if (Option.isNone(username)) {
      return yield* Effect.die(new Error('The signed-in user does not exist in the store'));
    }
    const excludeCredentials = yield* store.listPasskeys(userId);
    const options = yield* Effect.promise(() =>
      createRegistrationOptions(config, {
        userId,
        username: username.value,
        excludeCredentials,
      }),
    );
    return yield* putChallenge(options, (issued) => ({ ...issued, purpose: 'add', userId }));
  });

/**
 * Verifies another passkey of a signed-in user and stores it, in one unit of work of that user. `recheck` runs first in
 * that unit: when it fails, nothing is stored and its failure is returned.
 */
export const finishAddPasskey = <Failure = never, Requirements = never>(
  userId: string,
  input: FinishInput<RegistrationResponse> & {
    /**
     * The name the user gives the passkey. A missing or blank one becomes `defaultPasskeyName`. Nothing else is checked here:
     * decode it with `PasskeyNameSchema`.
     */
    readonly name?: string;
  },
  recheck: Effect.Effect<void, Failure, Requirements> = Effect.void,
): Effect.Effect<
  Passkey,
  PasskeyChallengeInvalid | PasskeyVerificationFailed | PasskeyAlreadyRegistered | Failure,
  Requirements | PasskeyConfig | PasskeyChallenges | PasskeyStore | PasskeyUnitOfWork
> =>
  Effect.gen(function* () {
    const store = yield* PasskeyStore;
    const unitOfWork = yield* PasskeyUnitOfWork;
    const entry = yield* takeChallenge(input.challengeId, 'add', (now) => ({ now, userId }));
    const passkey = yield* verifyNewPasskey(input.response, entry, input.name);
    yield* unitOfWork.run(
      userId,
      Effect.gen(function* () {
        yield* recheck;
        yield* assertNewCredential(passkey.credentialId);
        const outcome: unknown = yield* store.createPasskey(passkey);
        if (outcome === CreatePasskeyResult.Duplicate) {
          return yield* Effect.fail(new PasskeyAlreadyRegistered());
        }
        if (outcome !== CreatePasskeyResult.Created) {
          return yield* unexpectedAnswer('createPasskey', '"created" or "duplicate"', outcome);
        }
      }),
    );
    return toPasskey(passkey);
  });

/** The user's passkeys, oldest first. Those of the same moment are in the order of their credential IDs. */
export const listPasskeys = (
  userId: string,
): Effect.Effect<ReadonlyArray<Passkey>, never, PasskeyStore> =>
  Effect.gen(function* () {
    const store = yield* PasskeyStore;
    const stored = yield* store.listPasskeys(userId);
    return stored
      .toSorted(
        (left, right) =>
          left.createdAt - right.createdAt || (left.credentialId < right.credentialId ? -1 : 1),
      )
      .map(toPasskey);
  });

/**
 * Removes one of the user's passkeys, in one unit of work of that user. `recheck` runs first in that unit: when it fails,
 * nothing is removed and its failure is returned. `onRemoved` runs last, only when a passkey was removed.
 */
export const removePasskey = <
  HookRequirements = never,
  Failure = never,
  RecheckRequirements = never,
>(
  userId: string,
  credentialId: string,
  onRemoved?: (removed: RemovedPasskey) => Effect.Effect<void, never, HookRequirements>,
  recheck: Effect.Effect<void, Failure, RecheckRequirements> = Effect.void,
): Effect.Effect<
  void,
  PasskeyUnknownCredential | PasskeyLastCredential | Failure,
  HookRequirements | RecheckRequirements | PasskeyConfig | PasskeyStore | PasskeyUnitOfWork
> =>
  Effect.gen(function* () {
    const { keepLastPasskey = true } = yield* PasskeyConfig;
    const store = yield* PasskeyStore;
    const unitOfWork = yield* PasskeyUnitOfWork;
    yield* unitOfWork.run(
      userId,
      Effect.gen(function* () {
        yield* recheck;
        const outcome: unknown = yield* store.deletePasskey(userId, credentialId, keepLastPasskey);
        if (outcome === DeletePasskeyResult.NotFound) {
          return yield* Effect.fail(new PasskeyUnknownCredential());
        }
        if (outcome === DeletePasskeyResult.LastPasskey) {
          return yield* Effect.fail(new PasskeyLastCredential());
        }
        if (outcome !== DeletePasskeyResult.Deleted) {
          return yield* unexpectedAnswer(
            'deletePasskey',
            '"deleted", "not_found" or "last_passkey"',
            outcome,
          );
        }
        if (onRemoved !== undefined) {
          yield* onRemoved({ userId, credentialId });
        }
      }),
    );
  });
