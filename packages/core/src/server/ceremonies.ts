import type { AuthenticationOptions, PasskeyChallenge, RegistrationOptions } from '../api/types.ts';
import { ChallengePurpose, checkChallenge } from './challenges.ts';
import type { ChallengeEntry, ChallengeStore } from './challenges.ts';
import {
  PasskeyAlreadyRegistered,
  PasskeyChallengeInvalid,
  PasskeyNoneRegistered,
  PasskeyUnknownCredential,
  PasskeyVerificationFailed,
} from './errors.ts';
import { assertOrigins, assertRelyingPartyConfig } from './relying-party.ts';
import type { RelyingPartyConfig } from './relying-party.ts';
import { readCredentialId } from './response.ts';
import type { NewPasskey, PasskeyStore, StoredPasskey, VerifiedCredential } from './store.ts';
import {
  challengeTimeToLiveMilliseconds,
  createAuthenticationOptions,
  createRegistrationOptions,
  verifyAuthentication,
  verifyRegistration,
} from './verification.ts';

/** Settings of `createPasskeyCeremonies`. */
export interface PasskeyCeremoniesOptions extends RelyingPartyConfig {
  readonly store: PasskeyStore;
  /** Where pending challenges are kept. May be the same object as `store`. */
  readonly challenges: ChallengeStore;
}

/** What every finish method needs from the browser. */
export interface FinishCeremonyInput {
  /** The ID that came with the options. */
  readonly challengeId: string;
  /** The browser's response, as received. It is validated here. */
  readonly response: unknown;
  /** Replaces the configured `expectedOrigin` for this call. Never derive it from the request's headers. */
  readonly expectedOrigin?: string | readonly string[];
}

/**
 * A verified registration. Nothing is stored yet: the host creates the account and stores the passkey, both or neither.
 */
export interface VerifiedRegistration extends VerifiedCredential {
  /** The user ID the ceremony started with. No account has it unless the host adopts it. */
  readonly pendingUserId: string;
  /**
   * The name the ceremony started with. The client chose it and nothing checked whether it is free: insert a new
   * account, and never look one up by this name.
   */
  readonly username: string;
}

/** A verified sign-in. */
export interface AuthenticationResult {
  /** The passkey that signed in, with its new counter. */
  readonly passkey: StoredPasskey;
  /** Whether the authenticator verified the user. Always true when `userVerification` is `required`. */
  readonly userVerified: boolean;
  /** Whether the passkey is synced or backed up now. This can change over the life of a passkey. */
  readonly backedUp: boolean;
}

/**
 * The passkey ceremonies. Each one has two steps: `begin` gives the browser its options, `finish` verifies the answer.
 *
 * Every method throws a `PasskeyError` when the client's response is at fault. Any other error is a server fault.
 *
 * A challenge is not tied to the browser that started the ceremony. An endpoint that finishes one must therefore refuse
 * every media type but `application/json`, or check the `Origin` header. Otherwise a form on another site can sign your
 * visitor in to the attacker's account. `createPasskeyRoutes` does this for you.
 */
export interface PasskeyCeremonies {
  /**
   * Starts creating an account. `userId` must be new and opaque, for example from `crypto.randomUUID()`. Check the
   * username first: a blank one throws a `TypeError`, and its length is not limited here.
   */
  beginRegistration(input: {
    readonly userId: string;
    readonly username: string;
  }): Promise<PasskeyChallenge<RegistrationOptions>>;
  /**
   * Verifies the first passkey of a new account and stores nothing. The host must store the result with
   * `PasskeyStore.createPasskey` or an equally strict insert. When that answers `duplicate`, roll back the new
   * account and create no session.
   */
  finishRegistration(input: FinishCeremonyInput): Promise<VerifiedRegistration>;
  /** Starts adding a passkey to a signed-in account. */
  beginAddPasskey(userId: string): Promise<PasskeyChallenge<RegistrationOptions>>;
  /** Verifies and stores another passkey for the signed-in user. */
  finishAddPasskey(input: FinishCeremonyInput & { readonly userId: string }): Promise<NewPasskey>;
  /** Starts a sign-in. */
  beginAuthentication(): Promise<PasskeyChallenge<AuthenticationOptions>>;
  /** Verifies a sign-in and stores the new counter. */
  finishAuthentication(input: FinishCeremonyInput): Promise<AuthenticationResult>;
}

/** What `crypto.randomUUID()` returns. */
const challengeIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/** Binds the ceremonies to a site and its storage. Throws a `TypeError` when a setting can never work. */
export function createPasskeyCeremonies(options: PasskeyCeremoniesOptions): PasskeyCeremonies {
  assertRelyingPartyConfig(options);
  const { store, challenges } = options;

  const saveChallenge = async <Options extends { readonly challenge: string }>(
    ceremonyOptions: Options,
    entry: (issued: { readonly challenge: string; readonly expiresAt: number }) => ChallengeEntry,
  ): Promise<PasskeyChallenge<Options>> => {
    const challengeId = crypto.randomUUID();
    const expiresAt = Date.now() + challengeTimeToLiveMilliseconds;
    await challenges.saveChallenge(
      challengeId,
      entry({ challenge: ceremonyOptions.challenge, expiresAt }),
    );
    return { challengeId, options: ceremonyOptions };
  };

  /** The store deletes what it finds, so it only sees IDs that `saveChallenge` can have given it. */
  const takeChallenge = async (challengeId: unknown): Promise<ChallengeEntry | null> => {
    if (typeof challengeId !== 'string' || !challengeIdPattern.test(challengeId)) {
      throw new PasskeyChallengeInvalid();
    }
    return await challenges.takeChallenge(challengeId);
  };

  /** The settings for one finish call. Checked before the challenge is used up. */
  const configFor = ({ expectedOrigin }: FinishCeremonyInput): RelyingPartyConfig => {
    if (expectedOrigin === undefined) {
      return options;
    }
    assertOrigins('expectedOrigin', expectedOrigin);
    return { ...options, expectedOrigin };
  };

  /**
   * Refuses a credential ID that any user already has. The client chooses the ID, so storing it unchecked could replace
   * someone else's passkey. The store has the final say, because two registrations can pass this check together.
   */
  const assertNewCredential = async (credentialId: string): Promise<void> => {
    if (await store.findPasskey(credentialId)) {
      throw new PasskeyAlreadyRegistered();
    }
  };

  return {
    beginRegistration: async ({ userId, username }) => {
      const registrationOptions = await createRegistrationOptions(options, { userId, username });
      return await saveChallenge(registrationOptions, (issued) => ({
        ...issued,
        purpose: ChallengePurpose.Register,
        userId,
        username,
      }));
    },

    finishRegistration: async (input) => {
      const config = configFor(input);
      const entry = checkChallenge(
        await takeChallenge(input.challengeId),
        ChallengePurpose.Register,
        { now: Date.now() },
      );
      const credential = await verifyRegistration(config, {
        response: input.response,
        expectedChallenge: entry.challenge,
        userId: entry.userId,
      });
      await assertNewCredential(credential.credentialId);
      return { pendingUserId: entry.userId, username: entry.username, ...credential };
    },

    beginAddPasskey: async (userId) => {
      const username = await store.findUsername(userId);
      if (!username) {
        throw new Error('The signed-in user does not exist in the store');
      }
      const registrationOptions = await createRegistrationOptions(options, {
        userId,
        username,
        excludeCredentials: await store.listPasskeys(userId),
      });
      return await saveChallenge(registrationOptions, (issued) => ({
        ...issued,
        purpose: ChallengePurpose.Add,
        userId,
      }));
    },

    finishAddPasskey: async (input) => {
      const config = configFor(input);
      const { userId } = input;
      const entry = checkChallenge(await takeChallenge(input.challengeId), ChallengePurpose.Add, {
        now: Date.now(),
        userId,
      });
      const credential = await verifyRegistration(config, {
        response: input.response,
        expectedChallenge: entry.challenge,
        userId,
      });
      await assertNewCredential(credential.credentialId);
      const passkey: NewPasskey = { userId, ...credential };
      const outcome = await store.createPasskey(passkey);
      if (outcome === 'duplicate') {
        throw new PasskeyAlreadyRegistered({
          cause: new Error('Another registration stored this credential ID first'),
        });
      }
      if (outcome !== 'created') {
        throw new Error(
          `PasskeyStore.createPasskey must answer "created" or "duplicate", got "${String(outcome)}"`,
        );
      }
      return passkey;
    },

    beginAuthentication: async () => {
      if (store.hasAnyPasskeys && !(await store.hasAnyPasskeys())) {
        throw new PasskeyNoneRegistered();
      }
      return await saveChallenge(await createAuthenticationOptions(options), (issued) => ({
        ...issued,
        purpose: ChallengePurpose.Authenticate,
      }));
    },

    finishAuthentication: async (input) => {
      const config = configFor(input);
      const entry = checkChallenge(
        await takeChallenge(input.challengeId),
        ChallengePurpose.Authenticate,
        { now: Date.now() },
      );
      const stored = await store.findPasskey(readCredentialId(input.response));
      if (!stored) {
        throw new PasskeyUnknownCredential();
      }
      const { newCounter, userVerified, backedUp } = await verifyAuthentication(config, {
        response: input.response,
        expectedChallenge: entry.challenge,
        passkey: stored,
      });
      const updated = await store.updateCounter(stored.credentialId, stored.counter, newCounter);
      if (typeof updated !== 'boolean') {
        throw new Error(
          `PasskeyStore.updateCounter must answer true or false, got "${String(updated)}"`,
        );
      }
      if (!updated) {
        throw new PasskeyVerificationFailed({
          cause: new Error('Another sign-in changed the counter, or the passkey was removed'),
        });
      }
      return { passkey: { ...stored, counter: newCounter }, userVerified, backedUp };
    },
  };
}
