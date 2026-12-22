import { assert, describe, it } from '@effect/vitest';
import type { RegistrationResponse } from '@ionaru/passkeys/api';
import type { SoftRegisterOverrides } from '@ionaru/passkeys/testing';
import { Effect, Layer, Option } from 'effect';
import { TestClock } from 'effect/testing';

import {
  ceremonyOrigin,
  ceremonyRelyingPartyId,
  createCeremonyHarness,
  createLogRecorder,
  defaultAccount,
  defectOf,
  encodeBase64URL,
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
import { CreatePasskeyResult } from './store.ts';
import type { VerifiedPasskey } from './store.ts';
import type { ChallengeEntry } from './mod.ts';

const startTime = 1_000_000;

const challengeTimeToLiveMilliseconds = 300_000;

/** Flags: user present, user verified and attested data. */
const verifiedRegistrationFlags = 0x45;

/** Flags: user present and attested data, without user verification. */
const unverifiedRegistrationFlags = 0x41;

const backupEligibleAndStateFlags = 0x08 | 0x10;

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

/**
 * The same response with another signature counter, which the software authenticator always sets to 0. Attestation is
 * `none`, so no signature covers it. The counter follows the hash of the relying party ID and the flags.
 */
const withSignatureCounter = async (
  response: RegistrationResponse,
  counter: number,
): Promise<RegistrationResponse> => {
  const { attestationObject } = response.response;
  const binary = atob(attestationObject.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const hash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ceremonyRelyingPartyId)),
  );
  const authenticatorData = binary.indexOf(String.fromCharCode(...hash));
  assert.isAbove(authenticatorData, 0);
  new DataView(bytes.buffer).setUint32(authenticatorData + hash.length + 1, counter);
  return {
    ...response,
    response: { ...response.response, attestationObject: encodeBase64URL(bytes) },
  };
};

interface PreparedFinish {
  /** The ID of the challenge that the response answers. */
  readonly challengeId: string;
  /** Sends the right response with this challenge ID. */
  readonly finish: (
    challengeId: string,
  ) => Effect.Effect<unknown, { readonly _tag: string }, CeremonyServices>;
}

const finishFunctions: ReadonlyArray<{
  readonly finishFunction: string;
  readonly prepare: (
    harness: CeremonyHarness,
  ) => Effect.Effect<PreparedFinish, unknown, CeremonyServices>;
}> = [
  {
    finishFunction: 'finishRegistration',
    prepare: (harness: CeremonyHarness) =>
      Effect.map(startRegistration(harness), ({ challenge, response }): PreparedFinish => ({
        challengeId: challenge.challengeId,
        finish: (challengeId) => finishRegistration({ challengeId, response }),
      })),
  },
  {
    finishFunction: 'finishAuthentication',
    prepare: (harness: CeremonyHarness) =>
      Effect.gen(function* () {
        const { credential } = yield* seedPasskey(harness);
        const challenge = yield* beginAuthentication();
        const response = yield* Effect.promise(() =>
          harness.authenticator.authenticate(challenge.options, credential),
        );
        const prepared: PreparedFinish = {
          challengeId: challenge.challengeId,
          finish: (challengeId) =>
            finishAuthentication({ challengeId, response }, () => Effect.void),
        };
        return prepared;
      }),
  },
  {
    finishFunction: 'finishAddPasskey',
    prepare: (harness: CeremonyHarness) =>
      Effect.map(startAdding(harness), ({ challenge, response }): PreparedFinish => ({
        challengeId: challenge.challengeId,
        finish: (challengeId) => finishAddPasskey(defaultAccount.userId, { challengeId, response }),
      })),
  },
];

interface RefusedRegistration {
  readonly label: string;
  readonly overrides?: SoftRegisterOverrides;
  readonly alter?: (response: RegistrationResponse) => RegistrationResponse;
}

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

const anotherId = encodeBase64URLText('another-credential-id');

const refusedRegistrations: ReadonlyArray<RefusedRegistration> = [
  { label: 'from another origin', overrides: { origin: 'https://evil.example' } },
  { label: 'for another relying party ID', overrides: { rpId: 'evil.example' } },
  {
    label: 'over another challenge',
    overrides: { challenge: encodeBase64URLText('another-challenge-of-32-bytes-ab') },
  },
  { label: 'without user verification', overrides: { flags: unverifiedRegistrationFlags } },
  { label: 'with an algorithm outside the list', overrides: { algorithm: -36 } },
  {
    label: 'whose rawId differs from its id',
    alter: (response) => ({ ...response, rawId: anotherId }),
  },
  {
    label: 'whose id and rawId are both replaced',
    alter: (response) => ({ ...response, id: anotherId, rawId: anotherId }),
  },
  { label: 'with a credential ID of 1024 bytes', overrides: { credentialIdLength: 1024 } },
];

describe('beginRegistration', () => {
  it.effect('answers a UUID as the challenge ID', () =>
    Effect.gen(function* () {
      const challenge = yield* beginRegistration(defaultAccount);

      assert.match(challenge.challengeId, uuidPattern);
    }).pipe(Effect.provide(createCeremonyHarness().layer)),
  );

  it.effect('puts the UTF-8 bytes of the user ID and the username in the options', () =>
    Effect.gen(function* () {
      const { options } = yield* beginRegistration({ userId: 'zoë-1', username: 'Zoë' });

      assert.strictEqual(options.user.id, encodeBase64URLText('zoë-1'));
      assert.strictEqual(options.user.name, 'Zoë');
      assert.strictEqual(options.user.displayName, 'Zoë');
    }).pipe(Effect.provide(createCeremonyHarness().layer)),
  );

  it.effect('asks for a verified, resident key with the fixed algorithms and timeout', () =>
    Effect.gen(function* () {
      const { options } = yield* beginRegistration(defaultAccount);

      assert.deepStrictEqual(
        options.pubKeyCredParams.map((parameters) => parameters.alg),
        [-8, -7, -257],
      );
      assert.strictEqual(options.authenticatorSelection?.residentKey, 'required');
      assert.strictEqual(options.authenticatorSelection?.userVerification, 'required');
      assert.strictEqual(options.attestation, 'none');
      assert.strictEqual(options.timeout, challengeTimeToLiveMilliseconds);
    }).pipe(Effect.provide(createCeremonyHarness().layer)),
  );

  it.effect('stores a register entry that expires after five minutes', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      yield* TestClock.setTime(startTime);
      const challenge = yield* beginRegistration(defaultAccount);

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

  it.effect.each([
    { label: 'an empty user ID', userId: '', username: 'Ann' },
    { label: 'a user ID of 65 bytes', userId: 'a'.repeat(65), username: 'Ann' },
    {
      label: 'a user ID of 66 bytes in 22 three-byte characters',
      userId: '€'.repeat(22),
      username: 'Ann',
    },
    { label: 'a blank username', userId: 'user-1', username: '   ' },
  ])('dies with a TypeError and stores no challenge for $label', ({ userId, username }) => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const defect = yield* defectOf(beginRegistration({ userId, username }));

      assert.instanceOf(defect, TypeError);
      assert.deepStrictEqual(harness.storedChallenges, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('accepts a user ID of 64 bytes', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { options } = yield* beginRegistration({ userId: 'a'.repeat(64), username: 'Ann' });

      assert.strictEqual(options.user.id, encodeBase64URLText('a'.repeat(64)));
      assert.strictEqual(harness.storedChallenges.length, 1);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('finishRegistration', () => {
  it.effect('returns the account and the verified passkey', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      yield* TestClock.setTime(startTime);
      const { challenge, response, credential } = yield* startRegistration(harness);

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
          transports: [],
          backedUp: false,
          userVerified: true,
          name: 'Passkey',
          createdAt: startTime,
          lastUsedAt: null,
        },
      });
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('writes nothing to the store', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness);

      yield* finishRegistration({ challengeId: challenge.challengeId, response });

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
        const { challengeId, finish } = yield* prepare(harness);
        yield* finish(challengeId);

        assert.strictEqual(yield* failureTagOf(finish(challengeId)), 'PasskeyChallengeInvalid');
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each(finishFunctions)(
    '$finishFunction fails with PasskeyChallengeInvalid for an unknown UUID',
    ({ prepare }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        const { finish } = yield* prepare(harness);
        const writesBefore = writeCalls(harness.store).length;

        const tag = yield* failureTagOf(finish(crypto.randomUUID()));

        assert.strictEqual(tag, 'PasskeyChallengeInvalid');
        assert.strictEqual(writeCalls(harness.store).length, writesBefore);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each(finishFunctions)(
    '$finishFunction does not ask the challenges for an ID that is no UUID',
    ({ prepare }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        const { challengeId, finish } = yield* prepare(harness);
        const takenBefore = harness.takenChallengeIds.length;

        // The last two contain the ID of the pending challenge.
        for (const noUuid of ['not-a-uuid', `prefix-${challengeId}`, `${challengeId}-suffix`]) {
          const tag = yield* failureTagOf(finish(noUuid));

          assert.strictEqual(tag, 'PasskeyChallengeInvalid', noUuid);
          assert.strictEqual(harness.takenChallengeIds.length, takenBefore, noUuid);
        }
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each(finishFunctions)(
    '$finishFunction fails with PasskeyChallengeInvalid at the moment the challenge expires',
    ({ prepare }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        yield* TestClock.setTime(startTime);
        const { challengeId, finish } = yield* prepare(harness);
        yield* TestClock.setTime(startTime + challengeTimeToLiveMilliseconds);

        assert.strictEqual(yield* failureTagOf(finish(challengeId)), 'PasskeyChallengeInvalid');
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each(finishFunctions)(
    '$finishFunction accepts a challenge one millisecond before it expires',
    ({ prepare }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        yield* TestClock.setTime(startTime);
        const { challengeId, finish } = yield* prepare(harness);
        yield* TestClock.setTime(startTime + challengeTimeToLiveMilliseconds - 1);

        yield* finish(challengeId);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each(finishFunctions)(
    '$finishFunction refuses an expired challenge that the challenges still return',
    ({ prepare }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        yield* TestClock.setTime(startTime);
        const { challengeId, finish } = yield* prepare(harness);
        yield* TestClock.setTime(startTime + challengeTimeToLiveMilliseconds);

        assert.strictEqual(yield* failureTagOf(finish(challengeId)), 'PasskeyChallengeInvalid');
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
        const { challengeId, finish } = yield* prepare(harness);
        yield* TestClock.setTime(startTime + challengeTimeToLiveMilliseconds - 1);

        yield* finish(challengeId);
      }).pipe(Effect.provide(createKeepingChallenges()), Effect.provide(harness.layer));
    },
  );

  // In the six tests below the response is right for the finish function: only the purpose of the challenge is not.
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

  it.effect('finishRegistration refuses an authenticate challenge', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const authentication = yield* beginAuthentication();
      const { response } = yield* startRegistration(harness, {
        challenge: authentication.options.challenge,
      });

      const tag = yield* failureTagOf(
        finishRegistration({ challengeId: authentication.challengeId, response }),
      );

      assert.strictEqual(tag, 'PasskeyChallengeInvalid');
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('finishAddPasskey refuses an authenticate challenge', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const authentication = yield* beginAuthentication();
      const { response } = yield* startAdding(harness, {
        challenge: authentication.options.challenge,
      });

      const tag = yield* failureTagOf(
        finishAddPasskey('user-1', { challengeId: authentication.challengeId, response }),
      );

      assert.strictEqual(tag, 'PasskeyChallengeInvalid');
      assert.deepStrictEqual(writeCalls(harness.store), []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('finishRegistration refuses an add challenge', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startAdding(harness);

      const tag = yield* failureTagOf(
        finishRegistration({ challengeId: challenge.challengeId, response }),
      );

      assert.strictEqual(tag, 'PasskeyChallengeInvalid');
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('finishAuthentication refuses an add challenge', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness);
      const challenge = yield* beginAddPasskey('user-1');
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
    ({ overrides, alter }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        const { challenge, response } = yield* startRegistration(harness, overrides);
        const { challengeId } = challenge;

        const tag = yield* failureTagOf(
          finishRegistration({ challengeId, response: alter?.(response) ?? response }),
        );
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
    ({ overrides, alter }) => {
      const harness = createCeremonyHarness();

      return Effect.gen(function* () {
        const { challenge, response } = yield* startAdding(harness, overrides);
        const { challengeId } = challenge;

        const tag = yield* failureTagOf(
          finishAddPasskey('user-1', { challengeId, response: alter?.(response) ?? response }),
        );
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

  it.effect('finishRegistration accepts a credential ID of 1023 bytes', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { challenge, response, credential } = yield* startRegistration(harness, {
        credentialIdLength: 1023,
      });

      const verified = yield* finishRegistration({
        challengeId: challenge.challengeId,
        response,
      });

      assert.strictEqual(verified.passkey.credentialId, credential.id);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('finishAddPasskey accepts a credential ID of 1023 bytes', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { challenge, response, credential } = yield* startAdding(harness, {
        credentialIdLength: 1023,
      });

      const passkey = yield* finishAddPasskey('user-1', {
        challengeId: challenge.challengeId,
        response,
      });

      assert.strictEqual(passkey.credentialId, credential.id);
      assert.isTrue(harness.store.passkeys.has(credential.id));
    }).pipe(Effect.provide(harness.layer));
  });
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

describe('the authenticator data of a registration', () => {
  it.effect('takes over the signature counter', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness);

      const verified = yield* finishRegistration({
        challengeId: challenge.challengeId,
        response: yield* Effect.promise(() => withSignatureCounter(response, 7)),
      });

      assert.strictEqual(verified.passkey.counter, 7);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('drops unknown transports and keeps the order of the known ones', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness, {
        transports: ['usb', 'carrier-pigeon', 'internal', 'hybrid'],
      });

      const verified = yield* finishRegistration({
        challengeId: challenge.challengeId,
        response,
      });

      assert.deepStrictEqual([...verified.passkey.transports], ['usb', 'internal', 'hybrid']);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('reports a passkey with the BE and BS flags as backed up', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness, {
        flags: verifiedRegistrationFlags | backupEligibleAndStateFlags,
      });

      const verified = yield* finishRegistration({
        challengeId: challenge.challengeId,
        response,
      });

      assert.isTrue(verified.passkey.backedUp);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('userVerification preferred', () => {
  const preferred = { userVerification: 'preferred' } as const;

  it.effect('says preferred in the options of all three ceremonies', () => {
    const harness = createCeremonyHarness({ settings: preferred });

    return Effect.gen(function* () {
      harness.store.usernames.set('user-1', 'Ann');

      const registration = yield* beginRegistration(defaultAccount);
      const adding = yield* beginAddPasskey('user-1');
      const authentication = yield* beginAuthentication();

      assert.strictEqual(
        registration.options.authenticatorSelection?.userVerification,
        'preferred',
      );
      assert.strictEqual(adding.options.authenticatorSelection?.userVerification, 'preferred');
      assert.strictEqual(authentication.options.userVerification, 'preferred');
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('accepts a registration without the UV flag and reports userVerified false', () => {
    const harness = createCeremonyHarness({ settings: preferred });

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness, {
        flags: unverifiedRegistrationFlags,
      });

      const verified = yield* finishRegistration({
        challengeId: challenge.challengeId,
        response,
      });

      assert.isFalse(verified.passkey.userVerified);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    'accepts an added passkey without the UV flag and gives createPasskey userVerified false',
    () => {
      const created: VerifiedPasskey[] = [];
      const harness = createCeremonyHarness({
        settings: preferred,
        storeOverrides: {
          createPasskey: (passkey) =>
            Effect.sync(() => {
              created.push(passkey);
              return CreatePasskeyResult.Created;
            }),
        },
      });

      return Effect.gen(function* () {
        const { challenge, response, credential } = yield* startAdding(harness, {
          flags: unverifiedRegistrationFlags,
        });

        yield* finishAddPasskey('user-1', { challengeId: challenge.challengeId, response });

        assert.deepStrictEqual(
          created.map(({ credentialId, userVerified }) => ({ credentialId, userVerified })),
          [{ credentialId: credential.id, userVerified: false }],
        );
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect(
    'accepts a sign-in without the UV flag and gives onAuthenticated userVerified false',
    () => {
      const harness = createCeremonyHarness({ settings: preferred });

      return Effect.gen(function* () {
        const { credential } = yield* seedPasskey(harness);
        const challenge = yield* beginAuthentication();
        const response = yield* Effect.promise(() =>
          harness.authenticator.authenticate(challenge.options, credential, { flags: 0x01 }),
        );

        const userVerified = yield* finishAuthentication(
          { challengeId: challenge.challengeId, response },
          (passkey) => Effect.succeed(passkey.userVerified),
        );

        assert.isFalse(userVerified);
      }).pipe(Effect.provide(harness.layer));
    },
  );
});

describe('the expected origins', () => {
  const origins = [ceremonyOrigin, 'https://app.example.com'];
  const settings = { expectedOrigin: origins };

  it.effect.each(origins.map((origin) => ({ origin })))(
    'accepts a registration and a sign-in from $origin of the list',
    ({ origin }) => {
      const harness = createCeremonyHarness({ settings });

      return Effect.gen(function* () {
        const { credential } = yield* seedPasskey(harness, {}, defaultAccount, { origin });
        const challenge = yield* beginAuthentication();
        const response = yield* Effect.promise(() =>
          harness.authenticator.authenticate(challenge.options, credential, { origin }),
        );

        const userId = yield* finishAuthentication(
          { challengeId: challenge.challengeId, response },
          (passkey) => Effect.succeed(passkey.userId),
        );

        assert.strictEqual(userId, 'user-1');
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect('refuses an origin outside the list', () => {
    const harness = createCeremonyHarness({ settings });

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness, {
        origin: 'https://other.example.com',
      });

      const tag = yield* failureTagOf(
        finishRegistration({ challengeId: challenge.challengeId, response }),
      );

      assert.strictEqual(tag, 'PasskeyVerificationFailed');
    }).pipe(Effect.provide(harness.layer));
  });

  const topOrigin = 'https://partner.example';

  const refusedFrames = [
    { label: 'when no top origin is expected', settings: {} },
    {
      label: 'when another top origin is expected',
      settings: { expectedTopOrigin: 'https://other.example' },
    },
  ];

  it.effect.each(refusedFrames)(
    'refuses a registration from a cross-origin iframe $label',
    (refused) => {
      const harness = createCeremonyHarness({ settings: refused.settings });

      return Effect.gen(function* () {
        const { challenge, response } = yield* startRegistration(harness, {
          crossOrigin: true,
          topOrigin,
        });

        const tag = yield* failureTagOf(
          finishRegistration({ challengeId: challenge.challengeId, response }),
        );

        assert.strictEqual(tag, 'PasskeyVerificationFailed');
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect.each(refusedFrames)(
    'refuses a sign-in from a cross-origin iframe $label',
    (refused) => {
      const harness = createCeremonyHarness({ settings: refused.settings });

      return Effect.gen(function* () {
        const { credential } = yield* seedPasskey(harness);
        const challenge = yield* beginAuthentication();
        const response = yield* Effect.promise(() =>
          harness.authenticator.authenticate(challenge.options, credential, {
            crossOrigin: true,
            topOrigin,
          }),
        );

        const tag = yield* failureTagOf(
          finishAuthentication({ challengeId: challenge.challengeId, response }, () => Effect.void),
        );

        assert.strictEqual(tag, 'PasskeyVerificationFailed');
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect('accepts a cross-origin iframe under the expected top origin', () => {
    const harness = createCeremonyHarness({ settings: { expectedTopOrigin: topOrigin } });
    const frame = { crossOrigin: true, topOrigin };

    return Effect.gen(function* () {
      const { credential } = yield* seedPasskey(harness, {}, defaultAccount, frame);
      const challenge = yield* beginAuthentication();
      const response = yield* Effect.promise(() =>
        harness.authenticator.authenticate(challenge.options, credential, frame),
      );

      const userId = yield* finishAuthentication(
        { challengeId: challenge.challengeId, response },
        (passkey) => Effect.succeed(passkey.userId),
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

  it.effect('logs at most 300 characters of the reason', () =>
    Effect.gen(function* () {
      const { entries } = yield* registerFrom(`https://evil.example/${'a'.repeat(1000)}`);

      assert.strictEqual(entries.length, 1);
      const message = entries[0]?.message ?? '';
      assert.isTrue(message.startsWith(verificationPrefix));
      assert.include(message, 'https://evil.example/aaa');
      assert.isAtMost(message.length - verificationPrefix.length, 300);
    }),
  );

  it.effect.each([
    { label: 'a carriage return and line feed', lineBreak: '\r\n' },
    { label: 'a line separator (U+2028)', lineBreak: '\u2028' },
    { label: 'a paragraph separator (U+2029)', lineBreak: '\u2029' },
  ])('logs one line when the origin of the client has $label', ({ lineBreak }) =>
    Effect.gen(function* () {
      const { entries } = yield* registerFrom(`https://evil.example${lineBreak}forged line`);

      assert.strictEqual(entries.length, 1);
      const message = entries[0]?.message ?? '';
      assert.include(message, 'forged line');
      assert.notMatch(message, /[\r\n\u2028\u2029]/);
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

  const longCredentialId = { credentialIdLength: 1024 };

  it.effect.each([
    {
      finishFunction: 'finishRegistration',
      attempt: (harness: CeremonyHarness) =>
        Effect.map(startRegistration(harness, longCredentialId), ({ challenge, response }) =>
          finishRegistration({ challengeId: challenge.challengeId, response }),
        ),
    },
    {
      finishFunction: 'finishAddPasskey',
      attempt: (harness: CeremonyHarness) =>
        Effect.map(startAdding(harness, longCredentialId), ({ challenge, response }) =>
          finishAddPasskey('user-1', { challengeId: challenge.challengeId, response }),
        ),
    },
  ])('$finishFunction logs one warning for a credential ID of 1024 bytes', ({ attempt }) => {
    const harness = createCeremonyHarness();
    const recorder = createLogRecorder();

    return Effect.gen(function* () {
      const finish: Effect.Effect<unknown, { readonly _tag: string }, CeremonyServices> =
        yield* attempt(harness);

      const tag = yield* failureTagOf(finish.pipe(Effect.provide(recorder.layer)));

      assert.strictEqual(tag, 'PasskeyVerificationFailed');
      assert.deepStrictEqual(
        recorder.entries.map((entry) => entry.level),
        ['Warn'],
      );
      assert.isTrue(recorder.entries[0]?.message.startsWith(verificationPrefix));
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect.each([
    { label: 'a used challenge', use: true, ageMilliseconds: 0 },
    { label: 'an expired challenge', use: false, ageMilliseconds: challengeTimeToLiveMilliseconds },
  ])('logs nothing for $label', ({ use, ageMilliseconds }) => {
    const harness = createCeremonyHarness();
    const recorder = createLogRecorder();

    return Effect.gen(function* () {
      const { challenge, response } = yield* startRegistration(harness);
      const input = { challengeId: challenge.challengeId, response };
      if (use) {
        yield* finishRegistration(input);
      }
      yield* TestClock.adjust(ageMilliseconds);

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
