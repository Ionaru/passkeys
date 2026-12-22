// Setup shared by the ceremony tests.
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';
import type {
  SoftAuthenticator,
  SoftCredential,
  SoftRegisterOverrides,
} from '@ionaru/passkeys/testing';
import { Cause, Deferred, Effect, Exit, Layer, Logger } from 'effect';

import { beginRegistration, finishRegistration } from '../server/ceremonies.ts';
import { PasskeyChallenges } from '../server/challenges.ts';
import { PasskeyConfig } from '../server/config.ts';
import type { PasskeyConfigShape } from '../server/config.ts';
import type { ChallengeEntry } from '../server/mod.ts';
import type { PasskeyStore, PasskeyStoreShape, StoredPasskey } from '../server/store.ts';
import { PasskeyUnitOfWork } from '../server/unit-of-work.ts';
import { createMemoryPasskeyStore } from './memory-passkey-store.ts';
import type { MemoryPasskeyStore, StoreCall } from './memory-passkey-store.ts';
import { createRecordingUnitOfWork } from './recording-unit-of-work.ts';

export const ceremonyOrigin: string = 'https://example.com';

export const ceremonyRelyingPartyId: string = 'example.com';

export const uuidPattern: RegExp =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Account {
  readonly userId: string;
  readonly username: string;
}

export const defaultAccount: Account = { userId: 'user-1', username: 'Ann' };

export type CeremonyServices = PasskeyConfig | PasskeyChallenges | PasskeyStore | PasskeyUnitOfWork;

export interface CeremonyHarness {
  readonly authenticator: SoftAuthenticator;
  readonly store: MemoryPasskeyStore;
  /** The user IDs of the units of work that ran. */
  readonly runs: ReadonlyArray<string>;
  /** With `delayUnitOfWork`: done when the first unit of work waits. */
  readonly unitOfWorkRequested: Effect.Effect<void>;
  /** With `delayUnitOfWork`: lets the units of work go on, as when a lock comes free. */
  readonly releaseUnitOfWork: Effect.Effect<void>;
  /** Every challenge that was stored. */
  readonly storedChallenges: ReadonlyArray<{
    readonly challengeId: string;
    readonly entry: ChallengeEntry;
  }>;
  /** Every challenge ID that was asked for. */
  readonly takenChallengeIds: ReadonlyArray<string>;
  /** Provide it once around a whole test: every build starts without challenges. */
  readonly layer: Layer.Layer<CeremonyServices>;
}

export function createCeremonyHarness(
  options: {
    readonly settings?: Partial<PasskeyConfigShape>;
    readonly storeOverrides?: Partial<PasskeyStoreShape>;
    readonly delayUnitOfWork?: boolean;
  } = {},
): CeremonyHarness {
  const store = createMemoryPasskeyStore(options.storeOverrides);
  const unitOfWork = createRecordingUnitOfWork();
  const requested = Deferred.makeUnsafe<void>();
  const released = Deferred.makeUnsafe<void>();
  const delayedUnitOfWork = Layer.effect(PasskeyUnitOfWork)(
    Effect.map(PasskeyUnitOfWork, (inner) => ({
      run: (userId, effect) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(requested, undefined);
          yield* Deferred.await(released);
          return yield* inner.run(userId, effect);
        }),
    })),
  ).pipe(Layer.provide(unitOfWork.layer));
  const storedChallenges: { challengeId: string; entry: ChallengeEntry }[] = [];
  const takenChallengeIds: string[] = [];

  // The memory challenges, with a record of what is asked of them.
  const challenges = Layer.effect(PasskeyChallenges)(
    Effect.gen(function* () {
      const memory = yield* PasskeyChallenges;
      return {
        put: (challengeId: string, entry: ChallengeEntry) =>
          Effect.suspend(() => {
            storedChallenges.push({ challengeId, entry });
            return memory.put(challengeId, entry);
          }),
        take: (challengeId: string) =>
          Effect.suspend(() => {
            takenChallengeIds.push(challengeId);
            return memory.take(challengeId);
          }),
      };
    }),
  ).pipe(Layer.provide(PasskeyChallenges.memory()));

  const config = PasskeyConfig.layer({
    rpId: ceremonyRelyingPartyId,
    rpName: 'Test',
    expectedOrigin: ceremonyOrigin,
    ...options.settings,
  });

  return {
    authenticator: createSoftAuthenticator({
      origin: ceremonyOrigin,
      rpId: ceremonyRelyingPartyId,
    }),
    store,
    runs: unitOfWork.runs,
    unitOfWorkRequested: Deferred.await(requested),
    releaseUnitOfWork: Effect.asVoid(Deferred.succeed(released, undefined)),
    storedChallenges,
    takenChallengeIds,
    layer: Layer.mergeAll(
      config,
      challenges,
      store.layer,
      options.delayUnitOfWork === true ? delayedUnitOfWork : unitOfWork.layer,
    ),
  };
}

/** The base64url of the UTF-8 bytes of a text, as a user handle or credential ID. */
export function encodeBase64URLText(text: string): string {
  return encodeBase64URL(new TextEncoder().encode(text));
}

export function encodeBase64URL(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

export function storedPasskey(
  credentialId: string,
  overrides: Partial<StoredPasskey> = {},
): StoredPasskey {
  return {
    userId: defaultAccount.userId,
    credentialId,
    publicKey: 'cHVibGljLWtleQ',
    counter: 0,
    transports: [],
    backedUp: false,
    name: 'Passkey',
    createdAt: 0,
    lastUsedAt: null,
    ...overrides,
  };
}

/** Registers a passkey through the ceremonies and puts it and its owner in the store, as a host would. */
export function seedPasskey(
  harness: CeremonyHarness,
  overrides: Partial<StoredPasskey> = {},
  account: Account = defaultAccount,
  registerOverrides: SoftRegisterOverrides = {},
): Effect.Effect<
  { readonly credential: SoftCredential; readonly passkey: StoredPasskey },
  never,
  CeremonyServices
> {
  return Effect.gen(function* () {
    const challenge = yield* beginRegistration(account);
    const { response, credential } = yield* Effect.promise(() =>
      harness.authenticator.register(challenge.options, registerOverrides),
    );
    const verified = yield* finishRegistration({
      challengeId: challenge.challengeId,
      response,
    });
    const { userVerified: _userVerified, ...registered } = verified.passkey;
    const passkey: StoredPasskey = { ...registered, ...overrides };
    harness.store.passkeys.set(passkey.credentialId, passkey);
    harness.store.usernames.set(account.userId, account.username);
    return { credential, passkey };
  }).pipe(Effect.orDie);
}

/** The calls of the store methods that change something. */
export function writeCalls(store: MemoryPasskeyStore): ReadonlyArray<StoreCall> {
  return store.calls.filter(
    (call) =>
      call.method === 'createPasskey' ||
      call.method === 'updateCounter' ||
      call.method === 'deletePasskey',
  );
}

/** The tag of the failure of an effect that must fail. */
export function failureTagOf<Success, Tag extends string, Requirements>(
  effect: Effect.Effect<Success, { readonly _tag: Tag }, Requirements>,
): Effect.Effect<Tag, Success, Requirements> {
  return Effect.map(Effect.flip(effect), (failure) => failure._tag);
}

/** The defect of an effect that must die without a typed failure. */
export function defectOf<Success, Failure, Requirements>(
  effect: Effect.Effect<Success, Failure, Requirements>,
): Effect.Effect<unknown, never, Requirements> {
  return Effect.map(Effect.exit(effect), (exit) => {
    if (Exit.isSuccess(exit)) {
      throw new Error('Expected a defect, but the effect succeeded');
    }
    if (Cause.hasFails(exit.cause) || !Cause.hasDies(exit.cause)) {
      throw new Error(`Expected only a defect, got: ${Cause.pretty(exit.cause)}`);
    }
    return Cause.squash(exit.cause);
  });
}

export interface LogRecorder {
  /** Replaces the loggers of the effect it is provided to. */
  readonly layer: Layer.Layer<never>;
  readonly entries: ReadonlyArray<{ readonly level: string; readonly message: string }>;
}

export function createLogRecorder(): LogRecorder {
  const entries: { level: string; message: string }[] = [];
  const logger = Logger.make<unknown, void>(({ logLevel, message }) => {
    entries.push({
      level: logLevel,
      message: Array.isArray(message) ? message.map(String).join(' ') : String(message),
    });
  });
  return { layer: Logger.layer([logger]), entries };
}
