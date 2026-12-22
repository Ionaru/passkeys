import { assert, describe, it } from '@effect/vitest';
import type { SoftAuthenticateOverrides, SoftCredential } from '@ionaru/passkeys/testing';
import { Data, Deferred, Effect, Fiber, Option, Result } from 'effect';
import { TestClock } from 'effect/testing';

import {
  createCeremonyHarness,
  createLogRecorder,
  defectOf,
  encodeBase64URLText,
  failureTagOf,
  seedPasskey,
  uuidPattern,
  writeCalls,
} from '../test-support/ceremony-harness.ts';
import type { CeremonyHarness } from '../test-support/ceremony-harness.ts';
import { CurrentRun } from '../test-support/recording-unit-of-work.ts';
import { beginAuthentication, beginRegistration, finishAuthentication } from './ceremonies.ts';
import type { StoredPasskey, VerifiedPasskey } from './store.ts';

const startTime = 1_000_000;

const challengeTimeToLiveMilliseconds = 300_000;

/** Flags: user present and user verified. */
const verifiedSignInFlags = 0x05;

const backupEligibleAndStateFlags = 0x08 | 0x10;

/** A sign-in up to, not including, the finish. */
const startSignIn = (
  harness: CeremonyHarness,
  credential: SoftCredential,
  overrides: SoftAuthenticateOverrides = {},
) =>
  Effect.gen(function* () {
    const challenge = yield* beginAuthentication();
    const response = yield* Effect.promise(() =>
      harness.authenticator.authenticate(challenge.options, credential, overrides),
    );
    return { challenge, input: { challengeId: challenge.challengeId, response } };
  });

/** An `onAuthenticated` that keeps what it gets. */
const createHook = () => {
  const seen: VerifiedPasskey[] = [];
  const hook = (passkey: VerifiedPasskey) =>
    Effect.sync(() => {
      seen.push(passkey);
      return 'hook-result';
    });
  return { seen, hook };
};

describe('beginAuthentication', () => {
  it.effect('asks for a verified sign-in for the relying party, naming no credential', () =>
    Effect.gen(function* () {
      const { challengeId, options } = yield* beginAuthentication();

      assert.match(challengeId, uuidPattern);
      assert.strictEqual(options.rpId, 'example.com');
      assert.strictEqual(options.userVerification, 'required');
      assert.strictEqual(options.timeout, challengeTimeToLiveMilliseconds);
      assert.deepStrictEqual(options.allowCredentials ?? [], []);
    }).pipe(Effect.provide(createCeremonyHarness().layer)),
  );

  it.effect('stores an authenticate entry that expires after five minutes', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      yield* TestClock.setTime(startTime);
      const challenge = yield* beginAuthentication();

      assert.deepStrictEqual(harness.storedChallenges, [
        {
          challengeId: challenge.challengeId,
          entry: {
            purpose: 'authenticate',
            challenge: challenge.options.challenge,
            expiresAt: startTime + challengeTimeToLiveMilliseconds,
          },
        },
      ]);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('finishAuthentication', () => {
  it.effect('gives the hook the stored passkey with the new counter and time of use', () => {
    const harness = createCeremonyHarness();
    const { seen, hook } = createHook();
    const signInTime = startTime + 10_000;

    return Effect.gen(function* () {
      yield* TestClock.setTime(startTime);
      const { credential, passkey } = yield* seedPasskey(harness);
      yield* TestClock.setTime(signInTime);
      const { input } = yield* startSignIn(harness, credential);

      yield* finishAuthentication(input, hook);

      assert.deepStrictEqual(seen, [
        { ...passkey, counter: 1, lastUsedAt: signInTime, userVerified: true },
      ]);
      assert.deepStrictEqual(harness.store.passkeys.get(credential.id), {
        ...passkey,
        counter: 1,
        lastUsedAt: signInTime,
      });
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('returns the result of the hook', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential);

      const result = yield* finishAuthentication(input, createHook().hook);

      assert.strictEqual(result, 'hook-result');
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect.each([
    {
      label: 'true for a passkey stored as not backed up',
      stored: false,
      flags: verifiedSignInFlags | backupEligibleAndStateFlags,
      current: true,
    },
    {
      label: 'false for a passkey stored as backed up',
      stored: true,
      flags: verifiedSignInFlags,
      current: false,
    },
  ])('gives the hook the current backedUp: $label', ({ stored, flags, current }) => {
    const harness = createCeremonyHarness();
    const { seen, hook } = createHook();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness, { backedUp: stored });
      const { input } = yield* startSignIn(harness, credential, { flags });

      yield* finishAuthentication(input, hook);

      assert.deepStrictEqual(
        seen.map((passkey) => passkey.backedUp),
        [current],
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('updates the counter and runs the hook in one run of the passkey user', () => {
    const harness = createCeremonyHarness();
    const hookRuns: (string | undefined)[] = [];

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness, {}, { userId: 'user-7', username: 'Gil' });
      const { input } = yield* startSignIn(harness, credential);
      const callsBefore = harness.store.calls.length;

      yield* finishAuthentication(input, () =>
        Effect.gen(function* () {
          hookRuns.push(yield* CurrentRun);
        }),
      );

      assert.deepStrictEqual(harness.runs, ['user-7']);
      assert.deepStrictEqual(hookRuns, ['user-7']);
      // The lookup is outside the run, the update inside it.
      assert.deepStrictEqual(harness.store.calls.slice(callsBefore), [
        { method: 'findPasskey', run: undefined },
        { method: 'updateCounter', run: 'user-7' },
      ]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('starts no unit of work for a response that does not verify', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential, { tamper: true });

      const tag = yield* failureTagOf(finishAuthentication(input, createHook().hook));

      assert.strictEqual(tag, 'PasskeyVerificationFailed');
      assert.deepStrictEqual(harness.runs, []);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('an unknown credential', () => {
  it.effect('fails with PasskeyUnknownCredential when nothing is stored under the id', () => {
    const harness = createCeremonyHarness();
    const { seen, hook } = createHook();

    return Effect.gen(function* () {
      const registration = yield* beginRegistration({ userId: 'user-1', username: 'Ann' });
      const { credential } = yield* Effect.promise(() =>
        harness.authenticator.register(registration.options),
      );
      const { input } = yield* startSignIn(harness, credential);

      const tag = yield* failureTagOf(finishAuthentication(input, hook));

      assert.strictEqual(tag, 'PasskeyUnknownCredential');
      assert.deepStrictEqual(seen, []);
      assert.deepStrictEqual(writeCalls(harness.store), []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('fails verification before any lookup when rawId differs from id', () => {
    const harness = createCeremonyHarness();
    const { seen, hook } = createHook();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential, {
        id: encodeBase64URLText('another-credential-id'),
      });
      const callsBefore = harness.store.calls.length;

      const tag = yield* failureTagOf(finishAuthentication(input, hook));

      assert.strictEqual(tag, 'PasskeyVerificationFailed');
      assert.deepStrictEqual(harness.store.calls.slice(callsBefore), []);
      assert.deepStrictEqual(seen, []);
    }).pipe(Effect.provide(harness.layer));
  });
});

/** Sign-ins of the seeded passkey that do not verify. */
const refusedSignIns: ReadonlyArray<{
  readonly label: string;
  readonly storedCounter: number;
  readonly overrides: SoftAuthenticateOverrides;
}> = [
  {
    label: 'with the user handle of another user',
    storedCounter: 0,
    overrides: { userHandle: encodeBase64URLText('user-2') },
  },
  { label: 'with a tampered signature', storedCounter: 0, overrides: { tamper: true } },
  {
    label: 'from another origin',
    storedCounter: 0,
    overrides: { origin: 'https://evil.example' },
  },
  {
    label: 'for another relying party ID',
    storedCounter: 0,
    overrides: { rpId: 'evil.example' },
  },
  {
    label: 'over another challenge',
    storedCounter: 0,
    overrides: { challenge: encodeBase64URLText('another-challenge-of-32-bytes-ab') },
  },
  { label: 'without user verification', storedCounter: 0, overrides: { flags: 0x01 } },
  { label: 'with a counter equal to the stored 5', storedCounter: 5, overrides: { counter: 5 } },
];

describe('a sign-in that does not verify', () => {
  it.effect.each(refusedSignIns)(
    'fails with PasskeyVerificationFailed and changes nothing $label',
    ({ storedCounter, overrides }) => {
      const harness = createCeremonyHarness();
      const { seen, hook } = createHook();

      return Effect.gen(function* () {
        const { credential, passkey } = yield* seedPasskey(harness, { counter: storedCounter });
        const { input } = yield* startSignIn(harness, credential, overrides);

        const tag = yield* failureTagOf(finishAuthentication(input, hook));

        assert.strictEqual(tag, 'PasskeyVerificationFailed');
        assert.deepStrictEqual([...harness.store.passkeys.values()], [passkey]);
        assert.deepStrictEqual(writeCalls(harness.store), []);
        assert.deepStrictEqual(seen, []);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each([
    { label: 'counter 6 for a stored 5', storedCounter: 5, counter: 6 },
    { label: 'counter 0 for a stored 0', storedCounter: 0, counter: 0 },
  ])('accepts $label and stores it', ({ storedCounter, counter }) => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      yield* TestClock.setTime(startTime);
      const { credential } = yield* seedPasskey(harness, { counter: storedCounter });
      const { input } = yield* startSignIn(harness, credential, { counter });

      yield* finishAuthentication(input, createHook().hook);

      const stored = harness.store.passkeys.get(credential.id);
      assert.strictEqual(stored?.counter, counter);
      assert.strictEqual(stored?.lastUsedAt, startTime);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('accepts a response without a user handle', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential, { userHandle: null });

      const result = yield* finishAuthentication(input, createHook().hook);

      assert.strictEqual(result, 'hook-result');
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('signs in a user whose ID has multibyte characters', () => {
    const harness = createCeremonyHarness();
    const { seen, hook } = createHook();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(
        harness,
        {},
        { userId: 'zoë-€-😀', username: 'Zoë' },
      );
      const { input } = yield* startSignIn(harness, credential);

      yield* finishAuthentication(input, hook);

      assert.deepStrictEqual(
        seen.map((passkey) => passkey.userId),
        ['zoë-€-😀'],
      );
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('the challenge after a failed sign-in', () => {
  /** Answers the same challenge again, now with a response that is right. */
  const retry = (
    harness: CeremonyHarness,
    credential: SoftCredential,
    challenge: Effect.Success<ReturnType<typeof beginAuthentication>>,
  ) =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        harness.authenticator.authenticate(challenge.options, credential),
      );
      return yield* failureTagOf(
        finishAuthentication({ challengeId: challenge.challengeId, response }, createHook().hook),
      );
    });

  it.effect.each(refusedSignIns)(
    'is used up after a sign-in $label',
    ({ storedCounter, overrides }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        const { credential } = yield* seedPasskey(harness, { counter: storedCounter });
        const { challenge, input } = yield* startSignIn(harness, credential, overrides);
        const tag = yield* failureTagOf(finishAuthentication(input, createHook().hook));
        assert.strictEqual(tag, 'PasskeyVerificationFailed');

        assert.strictEqual(yield* retry(harness, credential, challenge), 'PasskeyChallengeInvalid');
        assert.deepStrictEqual(writeCalls(harness.store), []);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect('is used up after PasskeyUnknownCredential', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const other = yield* beginRegistration({ userId: 'user-2', username: 'Bob' });
      const unstored = yield* Effect.promise(() => harness.authenticator.register(other.options));
      const { challenge, input } = yield* startSignIn(harness, unstored.credential);
      const tag = yield* failureTagOf(finishAuthentication(input, createHook().hook));
      assert.strictEqual(tag, 'PasskeyUnknownCredential');

      assert.strictEqual(yield* retry(harness, credential, challenge), 'PasskeyChallengeInvalid');
      assert.deepStrictEqual(writeCalls(harness.store), []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('is used up after a rawId that differs from id', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { challenge, input } = yield* startSignIn(harness, credential, {
        id: encodeBase64URLText('another-credential-id'),
      });
      const tag = yield* failureTagOf(finishAuthentication(input, createHook().hook));
      assert.strictEqual(tag, 'PasskeyVerificationFailed');

      assert.strictEqual(yield* retry(harness, credential, challenge), 'PasskeyChallengeInvalid');
      assert.deepStrictEqual(writeCalls(harness.store), []);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('two sign-ins at the same time', () => {
  it.effect('lets exactly one with the same counter win and runs the hook once', () => {
    const bothRead = Deferred.makeUnsafe<void>();
    let holdLookups = false;
    let lookups = 0;
    // Each lookup reads the passkey, then waits for the other one, so that both see the old counter.
    const harness: CeremonyHarness = createCeremonyHarness({
      storeOverrides: {
        findPasskey: (credentialId) =>
          Effect.gen(function* () {
            const found = Option.fromUndefinedOr(harness.store.passkeys.get(credentialId));
            if (holdLookups) {
              lookups += 1;
              if (lookups === 2) {
                yield* Deferred.succeed(bothRead, undefined);
              }
              yield* Deferred.await(bothRead);
            }
            return found;
          }),
      },
    });
    const { seen, hook } = createHook();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const first = yield* startSignIn(harness, credential, { counter: 1 });
      const second = yield* startSignIn(harness, credential, { counter: 1 });
      holdLookups = true;

      const results = yield* Effect.all(
        [finishAuthentication(first.input, hook), finishAuthentication(second.input, hook)],
        { concurrency: 'unbounded', mode: 'result' },
      );

      assert.deepStrictEqual(
        results
          .map((result) => (Result.isFailure(result) ? result.failure._tag : result.success))
          .toSorted(),
        ['PasskeyVerificationFailed', 'hook-result'],
      );
      assert.strictEqual(seen.length, 1);
      assert.strictEqual(harness.store.passkeys.get(credential.id)?.counter, 1);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('a credential ID that moves to another account during a sign-in', () => {
  it.effect('does not sign the first account in, and leaves the new passkey alone', () => {
    const harness = createCeremonyHarness({ delayUnitOfWork: true });
    const { seen, hook } = createHook();

    return Effect.gen(function* () {
      const { credential, passkey } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential);
      const moved = { ...passkey, userId: 'user-2' };

      const signIn = yield* Effect.forkChild(failureTagOf(finishAuthentication(input, hook)));
      yield* harness.unitOfWorkRequested;
      harness.store.passkeys.set(passkey.credentialId, moved);
      yield* harness.releaseUnitOfWork;

      assert.strictEqual(yield* Fiber.join(signIn), 'PasskeyVerificationFailed');
      assert.deepStrictEqual(seen, []);
      assert.deepStrictEqual([...harness.store.passkeys.values()], [moved]);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('the hook and the counter update', () => {
  class HookRefused extends Data.TaggedError('HookRefused') {}

  it.effect('returns the error of a failing hook', () => {
    const harness = createCeremonyHarness();
    const refusal = new HookRefused();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential);

      const failure = yield* Effect.flip(finishAuthentication(input, () => Effect.fail(refusal)));

      assert.strictEqual(failure, refusal);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('fails verification and runs no hook when updateCounter answers false', () => {
    const harness = createCeremonyHarness({
      storeOverrides: { updateCounter: () => Effect.succeed(false) },
    });
    const { seen, hook } = createHook();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential);

      const tag = yield* failureTagOf(finishAuthentication(input, hook));

      assert.strictEqual(tag, 'PasskeyVerificationFailed');
      assert.deepStrictEqual(seen, []);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('a store that answers what the port does not allow', () => {
  it.effect('dies, naming updateCounter, when it answers 1', () => {
    const harness = createCeremonyHarness({
      storeOverrides: { updateCounter: () => Effect.succeed(1 as unknown as boolean) },
    });
    const { seen, hook } = createHook();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential);

      const defect = yield* defectOf(finishAuthentication(input, hook));

      assert.instanceOf(defect, Error);
      assert.include((defect as Error).message, 'updateCounter');
      assert.deepStrictEqual(seen, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect.each<{ label: string; corruption: Partial<StoredPasskey> }>([
    {
      label: 'a corrupt public key',
      corruption: { publicKey: encodeBase64URLText('this is not a COSE key') },
    },
    { label: 'a counter given as text', corruption: { counter: '0' as unknown as number } },
  ])('dies, without a failure, for a stored passkey with $label', ({ corruption }) => {
    const harness = createCeremonyHarness();
    const { seen, hook } = createHook();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness, corruption);
      const { input } = yield* startSignIn(harness, credential);

      // `defectOf` throws when the effect fails instead of dying.
      yield* defectOf(finishAuthentication(input, hook));

      assert.deepStrictEqual(seen, []);
      assert.deepStrictEqual(writeCalls(harness.store), []);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('the log of a refused sign-in', () => {
  it.effect('logs one warning with the reason of a failed verification', () => {
    const harness = createCeremonyHarness();
    const recorder = createLogRecorder();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential, {
        origin: 'https://evil.example',
      });

      const tag = yield* failureTagOf(
        finishAuthentication(input, createHook().hook).pipe(Effect.provide(recorder.layer)),
      );

      assert.strictEqual(tag, 'PasskeyVerificationFailed');
      assert.strictEqual(recorder.entries.length, 1);
      assert.strictEqual(recorder.entries[0]?.level, 'Warn');
      assert.isTrue(
        recorder.entries[0]?.message.startsWith('passkeys: PasskeyVerificationFailed: '),
      );
      assert.include(recorder.entries[0]?.message, 'https://evil.example');
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect.each([
    {
      label: 'a counter that updateCounter refuses',
      storeOverrides: { updateCounter: () => Effect.succeed(false) },
      overrides: {},
    },
    {
      label: 'a rawId that differs from id',
      storeOverrides: {},
      overrides: { id: encodeBase64URLText('another-credential-id') },
    },
  ])('logs one warning for $label', ({ storeOverrides, overrides }) => {
    const harness = createCeremonyHarness({ storeOverrides });
    const recorder = createLogRecorder();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential, overrides);

      const tag = yield* failureTagOf(
        finishAuthentication(input, createHook().hook).pipe(Effect.provide(recorder.layer)),
      );

      assert.strictEqual(tag, 'PasskeyVerificationFailed');
      assert.deepStrictEqual(
        recorder.entries.map((entry) => entry.level),
        ['Warn'],
      );
      assert.isTrue(
        recorder.entries[0]?.message.startsWith('passkeys: PasskeyVerificationFailed: '),
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect.each([
    { label: 'a used challenge', use: true, ageMilliseconds: 0 },
    { label: 'an expired challenge', use: false, ageMilliseconds: challengeTimeToLiveMilliseconds },
  ])('logs nothing for $label', ({ use, ageMilliseconds }) => {
    const harness = createCeremonyHarness();
    const recorder = createLogRecorder();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const { input } = yield* startSignIn(harness, credential);
      if (use) {
        yield* finishAuthentication(input, createHook().hook);
      }
      yield* TestClock.adjust(ageMilliseconds);

      const tag = yield* failureTagOf(
        finishAuthentication(input, createHook().hook).pipe(Effect.provide(recorder.layer)),
      );

      assert.strictEqual(tag, 'PasskeyChallengeInvalid');
      assert.deepStrictEqual(recorder.entries, []);
    }).pipe(Effect.provide(harness.layer));
  });
});
