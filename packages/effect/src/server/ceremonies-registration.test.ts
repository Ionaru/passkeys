import { assert, describe, it } from '@effect/vitest';
import type { RegistrationResponse } from '@ionaru/passkeys/api';
import type { SoftRegisterOverrides } from '@ionaru/passkeys/testing';
import { Effect, Layer, Option } from 'effect';
import { TestClock } from 'effect/testing';

import {
  ceremonyOrigin,
  createCeremonyHarness,
  createLogRecorder,
  defaultAccount,
  defectOf,
  encodeBase64URLText,
  failureTagOf,
  seedPasskey,
  storedPasskey,
  uuidPattern,
  writeCalls,
} from '../test-support/ceremony-harness.ts';
import type { CeremonyHarness, CeremonyServices } from '../test-support/ceremony-harness.ts';
import { PasskeyChallenges } from './challenges.ts';
import {
  beginAddPasskey,
  beginAuthentication,
  beginRegistration,
  finishAddPasskey,
  finishAuthentication,
  finishRegistration,
} from './ceremonies.ts';
import type { ChallengeEntry } from './mod.ts';

const startTime = 1_000_000;

const challengeTimeToLiveMilliseconds = 300_000;

/** Flags: user present, attested data, backup eligible and backed up, without user verification. */
const backedUpUnverifiedFlags = 0x01 | 0x40 | 0x08 | 0x10;

/** A registration up to, not including, the finish. */
const startRegistration = (
  harness: CeremonyHarness,
  overrides: SoftRegisterOverrides = {},
  account = defaultAccount,
) =>
  Effect.gen(function* () {
    const challenge = yield* beginRegistration(account);
    const registered = yield* Effect.promise(() =>
      harness.authenticator.register(challenge.options, overrides),
    );
    return { challenge, ...registered };
  });

/** Adding a passkey up to, not including, the finish. */
const startAdding = (harness: CeremonyHarness, overrides: SoftRegisterOverrides = {}) =>
  Effect.gen(function* () {
    harness.store.usernames.set(defaultAccount.userId, defaultAccount.username);
    const challenge = yield* beginAddPasskey(defaultAccount.userId);
    const registered = yield* Effect.promise(() =>
      harness.authenticator.register(challenge.options, overrides),
    );
    return { challenge, ...registered };
  });

/** What finishes a ceremony that was started, with the right response. */
type Finish = Effect.Effect<unknown, { readonly _tag: string }, CeremonyServices>;

const finishFunctions: ReadonlyArray<{
  readonly finishFunction: string;
  readonly prepare: (harness: CeremonyHarness) => Effect.Effect<Finish, unknown, CeremonyServices>;
}> = [
  {
    finishFunction: 'finishRegistration',
    prepare: (harness) =>
      Effect.map(startRegistration(harness), ({ challenge, response }) =>
        finishRegistration({ challengeId: challenge.challengeId, response }),
      ),
  },
  {
    finishFunction: 'finishAuthentication',
    prepare: (harness) =>
      Effect.gen(function* () {
        const { credential } = yield* seedPasskey(harness);
        const { challengeId, options } = yield* beginAuthentication();
        const response = yield* Effect.promise(() =>
          harness.authenticator.authenticate(options, credential),
        );
        return finishAuthentication({ challengeId, response }, () => Effect.void);
      }),
  },
  {
    finishFunction: 'finishAddPasskey',
    prepare: (harness) =>
      Effect.map(startAdding(harness), ({ challenge, response }) =>
        finishAddPasskey(defaultAccount.userId, { challengeId: challenge.challengeId, response }),
      ),
  },
];

/** Challenges that never drop an entry by themselves, which the port allows: `take` returns an expired entry too. */
const createKeepingChallenges = (): Layer.Layer<PasskeyChallenges> => {
  const entries = new Map<string, ChallengeEntry>();
  return Layer.succeed(PasskeyChallenges)({
    put: (challengeId, entry) =>
      Effect.sync(() => {
        entries.set(challengeId, entry);
      }),
    take: (challengeId) =>
      Effect.sync(() => {
        const entry = Option.fromUndefinedOr(entries.get(challengeId));
        entries.delete(challengeId);
        return entry;
      }),
  });
};

/** One for each error that core refuses a response with. Its own tests have every other reason. */
const refusedRegistrations: ReadonlyArray<{
  readonly label: string;
  readonly overrides: SoftRegisterOverrides;
}> = [
  { label: 'from another origin', overrides: { origin: 'https://evil.example' } },
  { label: 'with a credential ID of 1024 bytes', overrides: { credentialIdLength: 1024 } },
];

describe('beginRegistration', () => {
  it.effect('stores the account in a register entry that expires after five minutes', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      yield* TestClock.setTime(startTime);
      const challenge = yield* beginRegistration(defaultAccount);

      assert.match(challenge.challengeId, uuidPattern);
      assert.strictEqual(challenge.options.user.id, encodeBase64URLText('user-1'));
      assert.strictEqual(challenge.options.user.name, 'Ann');
      assert.deepStrictEqual(harness.storedChallenges, [
        {
          challengeId: challenge.challengeId,
          entry: {
            purpose: 'register',
            challenge: challenge.options.challenge,
            expiresAt: startTime + challengeTimeToLiveMilliseconds,
            userId: 'user-1',
            username: 'Ann',
          },
        },
      ]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('dies with a TypeError and stores no challenge for a blank username', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const defect = yield* defectOf(beginRegistration({ userId: 'user-1', username: '   ' }));

      assert.instanceOf(defect, TypeError);
      assert.deepStrictEqual(harness.storedChallenges, []);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('finishRegistration', () => {
  it.effect('returns the account with the verified passkey and stores nothing', () => {
    const harness = createCeremonyHarness({ settings: { userVerification: 'preferred' } });

    return Effect.gen(function* () {
      yield* TestClock.setTime(startTime);
      const { challenge, response, credential } = yield* startRegistration(harness, {
        flags: backedUpUnverifiedFlags,
        transports: ['usb', 'internal'],
      });

      const verified = yield* finishRegistration({
        challengeId: challenge.challengeId,
        response,
      });

      assert.match(verified.passkey.publicKey, /^[A-Za-z0-9_-]+$/);
      // The exact key set also proves that there is no `userHandle`.
      assert.deepStrictEqual(verified, {
        userId: 'user-1',
        username: 'Ann',
        passkey: {
          userId: 'user-1',
          credentialId: credential.id,
          publicKey: verified.passkey.publicKey,
          counter: 0,
          transports: ['usb', 'internal'],
          backedUp: true,
          userVerified: false,
          name: 'Passkey',
          createdAt: startTime,
          lastUsedAt: null,
        },
      });
      assert.deepStrictEqual(writeCalls(harness.store), []);
      assert.strictEqual(harness.store.passkeys.size, 0);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('the challenge of a finish function', () => {
  it.effect.each(finishFunctions)(
    '$finishFunction fails with PasskeyChallengeInvalid for a used challenge',
    ({ prepare }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        const finish = yield* prepare(harness);
        yield* finish;

        assert.strictEqual(yield* failureTagOf(finish), 'PasskeyChallengeInvalid');
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each(finishFunctions)(
    '$finishFunction refuses an expired challenge that the challenges still return',
    ({ prepare }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        yield* TestClock.setTime(startTime);
        const finish = yield* prepare(harness);
        yield* TestClock.setTime(startTime + challengeTimeToLiveMilliseconds);

        assert.strictEqual(yield* failureTagOf(finish), 'PasskeyChallengeInvalid');
      }).pipe(Effect.provide(createKeepingChallenges()), Effect.provide(harness.layer));
    },
  );

  // The control for the test above: the same challenges do give out a pending entry.
  it.effect.each(finishFunctions)(
    '$finishFunction accepts a pending challenge from challenges that keep expired ones',
    ({ prepare }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        yield* TestClock.setTime(startTime);
        const finish = yield* prepare(harness);
        yield* TestClock.setTime(startTime + challengeTimeToLiveMilliseconds - 1);

        yield* finish;
      }).pipe(Effect.provide(createKeepingChallenges()), Effect.provide(harness.layer));
    },
  );

  // In the two tests below the response is right for the finish function: only the purpose of the challenge is not.
  it.effect('finishAuthentication refuses a register challenge', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const challenge = yield* beginRegistration({ userId: 'user-2', username: 'Bob' });
      const response = yield* Effect.promise(() =>
        harness.authenticator.authenticate(challenge.options, credential),
      );

      const tag = yield* failureTagOf(
        finishAuthentication({ challengeId: challenge.challengeId, response }, () => Effect.void),
      );

      assert.strictEqual(tag, 'PasskeyChallengeInvalid');
      assert.deepStrictEqual(writeCalls(harness.store), []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('finishAddPasskey refuses a register challenge', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness);

      const tag = yield* failureTagOf(
        finishAddPasskey('user-1', { challengeId: challenge.challengeId, response }),
      );

      assert.strictEqual(tag, 'PasskeyChallengeInvalid');
      assert.deepStrictEqual(writeCalls(harness.store), []);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('a challenge ID that is no text', () => {
  // A host without HttpApi can pass on JSON that nothing decoded. A pattern matches a list of one UUID as well.
  it.effect('is refused without asking the challenges for it', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness);
      const challengeId = [challenge.challengeId] as unknown as string;

      const tag = yield* failureTagOf(finishRegistration({ challengeId, response }));

      assert.strictEqual(tag, 'PasskeyChallengeInvalid');
      assert.deepStrictEqual(harness.takenChallengeIds, []);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('a registration that does not verify', () => {
  it.effect.each(refusedRegistrations)(
    'finishRegistration refuses a response $label and uses up the challenge',
    ({ overrides }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        const { challenge, response } = yield* startRegistration(harness, overrides);
        const { challengeId } = challenge;

        const tag = yield* failureTagOf(finishRegistration({ challengeId, response }));
        const right = yield* Effect.promise(() =>
          harness.authenticator.register(challenge.options),
        );
        const again = yield* failureTagOf(
          finishRegistration({ challengeId, response: right.response }),
        );

        assert.strictEqual(tag, 'PasskeyVerificationFailed');
        assert.strictEqual(again, 'PasskeyChallengeInvalid');
        assert.deepStrictEqual(writeCalls(harness.store), []);
        assert.strictEqual(harness.store.passkeys.size, 0);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each(refusedRegistrations)(
    'finishAddPasskey refuses a response $label and uses up the challenge',
    ({ overrides }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        const { challenge, response } = yield* startAdding(harness, overrides);
        const { challengeId } = challenge;

        const tag = yield* failureTagOf(finishAddPasskey('user-1', { challengeId, response }));
        const right = yield* Effect.promise(() =>
          harness.authenticator.register(challenge.options),
        );
        const again = yield* failureTagOf(
          finishAddPasskey('user-1', { challengeId, response: right.response }),
        );

        assert.strictEqual(tag, 'PasskeyVerificationFailed');
        assert.strictEqual(again, 'PasskeyChallengeInvalid');
        assert.deepStrictEqual(writeCalls(harness.store), []);
        assert.strictEqual(harness.store.passkeys.size, 0);
      }).pipe(Effect.provide(harness.layer));
    },
  );
});

describe('a credential ID that is stored already', () => {
  const owners = [
    { label: 'another user', owner: 'user-2' },
    { label: 'the same user', owner: 'user-1' },
  ];

  it.effect.each(owners)(
    'finishRegistration fails with PasskeyAlreadyRegistered when $label has it',
    ({ owner }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        const { challenge, response, credential } = yield* startRegistration(harness);
        const existing = storedPasskey(credential.id, { userId: owner, name: 'Old' });
        harness.store.passkeys.set(credential.id, existing);

        const tag = yield* failureTagOf(
          finishRegistration({ challengeId: challenge.challengeId, response }),
        );

        assert.strictEqual(tag, 'PasskeyAlreadyRegistered');
        assert.deepStrictEqual([...harness.store.passkeys.values()], [existing]);
        assert.deepStrictEqual(writeCalls(harness.store), []);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each(owners)(
    'finishAddPasskey fails with PasskeyAlreadyRegistered when $label has it',
    ({ owner }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        const { challenge, response, credential } = yield* startAdding(harness);
        const existing = storedPasskey(credential.id, { userId: owner, name: 'Old' });
        harness.store.passkeys.set(credential.id, existing);

        const tag = yield* failureTagOf(
          finishAddPasskey('user-1', { challengeId: challenge.challengeId, response }),
        );

        assert.strictEqual(tag, 'PasskeyAlreadyRegistered');
        assert.deepStrictEqual([...harness.store.passkeys.values()], [existing]);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect(
    'finishAddPasskey fails with PasskeyAlreadyRegistered when createPasskey answers duplicate',
    () => {
      // The lookup misses the passkey, as when another request stores it just after.
      const harness = createCeremonyHarness({
        storeOverrides: { findPasskey: () => Effect.succeedNone },
      });

      return Effect.gen(function* () {
        const { challenge, response, credential } = yield* startAdding(harness);
        const existing = storedPasskey(credential.id, { userId: 'user-2', name: 'Old' });
        harness.store.passkeys.set(credential.id, existing);

        const tag = yield* failureTagOf(
          finishAddPasskey('user-1', { challengeId: challenge.challengeId, response }),
        );

        assert.strictEqual(tag, 'PasskeyAlreadyRegistered');
        assert.deepStrictEqual([...harness.store.passkeys.values()], [existing]);
      }).pipe(Effect.provide(harness.layer));
    },
  );
});

describe('the challenge after a refusal', () => {
  /** Finishes with a request that is refused, then with the right one for the same challenge. */
  const refusedThenRight = (
    harness: CeremonyHarness,
    refusedFinish: (input: {
      readonly challengeId: string;
      readonly response: RegistrationResponse;
    }) => Effect.Effect<unknown, { readonly _tag: string }, CeremonyServices>,
    expectedTag: string,
  ) =>
    Effect.gen(function* () {
      const { challenge, response } = yield* startAdding(harness);
      const input = { challengeId: challenge.challengeId, response };

      assert.strictEqual(yield* failureTagOf(refusedFinish(input)), expectedTag);
      harness.store.passkeys.clear();

      assert.strictEqual(
        yield* failureTagOf(finishAddPasskey(defaultAccount.userId, input)),
        'PasskeyChallengeInvalid',
      );
    });

  it.effect('is used up by a ceremony of another purpose', () => {
    const harness = createCeremonyHarness();
    return refusedThenRight(harness, finishRegistration, 'PasskeyChallengeInvalid').pipe(
      Effect.provide(harness.layer),
    );
  });

  it.effect('is used up by another user', () => {
    const harness = createCeremonyHarness();
    return refusedThenRight(
      harness,
      (input) => finishAddPasskey('user-2', input),
      'PasskeyChallengeInvalid',
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect('is used up by a credential ID that is stored already', () => {
    const harness = createCeremonyHarness();
    return refusedThenRight(
      harness,
      (input) =>
        Effect.suspend(() => {
          harness.store.passkeys.set(input.response.id, storedPasskey(input.response.id));
          return finishAddPasskey(defaultAccount.userId, input);
        }),
      'PasskeyAlreadyRegistered',
    ).pipe(Effect.provide(harness.layer));
  });

  it.effect('is used up by a failing recheck', () => {
    const harness = createCeremonyHarness();
    return refusedThenRight(
      harness,
      (input) =>
        finishAddPasskey(
          defaultAccount.userId,
          input,
          Effect.fail({ _tag: 'SessionEnded' } as const),
        ),
      'SessionEnded',
    ).pipe(Effect.provide(harness.layer));
  });
});

describe('a response that does not verify and names a stored credential ID', () => {
  // A lookup before the verification would tell anyone which credential IDs exist.
  it.effect.each(['finishRegistration', 'finishAddPasskey'] as const)(
    '%s fails verification without looking the ID up',
    (finishFunction) => {
      const harness = createCeremonyHarness();
      const overrides = { credentialId: 'c3RvbGVu', origin: 'https://evil.example' };
      harness.store.passkeys.set('c3RvbGVu', storedPasskey('c3RvbGVu', { userId: 'user-2' }));

      return Effect.gen(function* () {
        const { challenge, response } = yield* finishFunction === 'finishRegistration'
          ? startRegistration(harness, overrides)
          : startAdding(harness, overrides);
        const input = { challengeId: challenge.challengeId, response };

        const tag = yield* failureTagOf<unknown, string, CeremonyServices>(
          finishFunction === 'finishRegistration'
            ? finishRegistration(input)
            : finishAddPasskey(defaultAccount.userId, input),
        );

        assert.strictEqual(tag, 'PasskeyVerificationFailed');
        assert.notInclude(
          harness.store.calls.map((call) => call.method),
          'findPasskey',
        );
      }).pipe(Effect.provide(harness.layer));
    },
  );
});

describe('the settings of the site', () => {
  it.effect('decide where a registration and a sign-in may run', () => {
    const origin = 'https://app.example.com';
    const topOrigin = 'https://partner.example';
    const harness = createCeremonyHarness({
      settings: { expectedOrigin: [ceremonyOrigin, origin], expectedTopOrigin: topOrigin },
    });
    const place = { origin, crossOrigin: true, topOrigin };

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness, {}, defaultAccount, place);
      const { challengeId, options } = yield* beginAuthentication();
      const response = yield* Effect.promise(() =>
        harness.authenticator.authenticate(options, credential, place),
      );

      const userId = yield* finishAuthentication({ challengeId, response }, (passkey) =>
        Effect.succeed(passkey.userId),
      );

      assert.strictEqual(userId, 'user-1');
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('the log of a refused registration', () => {
  const verificationPrefix = 'passkeys: PasskeyVerificationFailed: ';

  /** Registers from a wrong origin and returns what was logged and the failure. */
  const registerFrom = (origin: string) =>
    Effect.gen(function* () {
      const harness = createCeremonyHarness();
      const recorder = createLogRecorder();

      const failure = yield* Effect.gen(function* () {
        const { challenge, response } = yield* startRegistration(harness, { origin });
        return yield* Effect.flip(
          finishRegistration({ challengeId: challenge.challengeId, response }).pipe(
            Effect.provide(recorder.layer),
          ),
        );
      }).pipe(Effect.provide(harness.layer));

      return { failure, entries: recorder.entries };
    });

  it.effect('logs one warning with the reason of a failed verification', () =>
    Effect.gen(function* () {
      const { entries } = yield* registerFrom('https://evil.example');

      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0]?.level, 'Warn');
      assert.isTrue(entries[0]?.message.startsWith(verificationPrefix));
      assert.include(entries[0]?.message, 'https://evil.example');
    }),
  );

  it.effect('logs a long reason with a line break as one short line', () =>
    Effect.gen(function* () {
      const { entries } = yield* registerFrom(`https://evil.example\r\nforged${'a'.repeat(1000)}`);

      assert.strictEqual(entries.length, 1);
      const message = entries[0]?.message ?? '';
      assert.include(message, 'https://evil.example forgedaaa');
      assert.isAtMost(message.length, verificationPrefix.length + 300);
    }),
  );

  it.effect('gives the failure itself no reason or cause', () =>
    Effect.gen(function* () {
      const { failure } = yield* registerFrom('https://evil.example');

      assert.strictEqual(failure._tag, 'PasskeyVerificationFailed');
      assert.isUndefined(Reflect.get(failure, 'reason'));
      assert.isUndefined(Reflect.get(failure, 'cause'));
      assert.notInclude(String(Reflect.get(failure, 'message') ?? ''), 'evil.example');
    }),
  );

  // Core gives this refusal no cause, so its own message is the reason.
  it.effect('logs one warning for a credential ID of 1024 bytes', () => {
    const harness = createCeremonyHarness();
    const recorder = createLogRecorder();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness, {
        credentialIdLength: 1024,
      });

      const tag = yield* failureTagOf(
        finishRegistration({ challengeId: challenge.challengeId, response }).pipe(
          Effect.provide(recorder.layer),
        ),
      );

      assert.strictEqual(tag, 'PasskeyVerificationFailed');
      assert.deepStrictEqual(recorder.entries, [
        {
          level: 'Warn',
          message: `${verificationPrefix}The credential ID is longer than 1023 bytes`,
        },
      ]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('logs nothing for a used challenge', () => {
    const harness = createCeremonyHarness();
    const recorder = createLogRecorder();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness);
      const input = { challengeId: challenge.challengeId, response };
      yield* finishRegistration(input);

      const tag = yield* failureTagOf(
        finishRegistration(input).pipe(Effect.provide(recorder.layer)),
      );

      assert.strictEqual(tag, 'PasskeyChallengeInvalid');
      assert.deepStrictEqual(recorder.entries, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('logs one warning for the challenge of another user', () => {
    const harness = createCeremonyHarness();
    const recorder = createLogRecorder();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startAdding(harness);

      const tag = yield* failureTagOf(
        finishAddPasskey('user-2', { challengeId: challenge.challengeId, response }).pipe(
          Effect.provide(recorder.layer),
        ),
      );

      assert.strictEqual(tag, 'PasskeyChallengeInvalid');
      assert.deepStrictEqual(
        recorder.entries.map((entry) => entry.message),
        ['passkeys: PasskeyChallengeInvalid: The challenge was issued to another user'],
      );
    }).pipe(Effect.provide(harness.layer));
  });
});
