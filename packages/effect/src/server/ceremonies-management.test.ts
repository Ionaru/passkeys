import type { CreatePasskeyResult } from '@ionaru/passkeys/server';
import { assert, describe, it } from '@effect/vitest';
import type { SoftRegisterOverrides } from '@ionaru/passkeys/testing';
import { Data, Effect } from 'effect';
import { TestClock } from 'effect/testing';

import {
  createCeremonyHarness,
  defectOf,
  encodeBase64URLText,
  failureTagOf,
  storedPasskey,
  uuidPattern,
  writeCalls,
} from '../test-support/ceremony-harness.ts';
import type { CeremonyHarness } from '../test-support/ceremony-harness.ts';
import { CurrentRun } from '../test-support/recording-unit-of-work.ts';
import {
  beginAddPasskey,
  beginAuthentication,
  finishAddPasskey,
  finishAuthentication,
  listPasskeys,
  removePasskey,
} from './ceremonies.ts';
import type { DeletePasskeyResult, StoredPasskey, VerifiedPasskey } from './store.ts';

const startTime = 1_000_000;

const challengeTimeToLiveMilliseconds = 300_000;

/** What a host's recheck fails with in these tests. */
class Revoked extends Data.TaggedError('Revoked') {}

const firstId = encodeBase64URLText('first-credential');

const secondId = encodeBase64URLText('second-credential');

const otherId = encodeBase64URLText('other-credential');

const store = (harness: CeremonyHarness, ...passkeys: StoredPasskey[]) => {
  for (const passkey of passkeys) {
    harness.store.passkeys.set(passkey.credentialId, passkey);
  }
};

/** Adding a passkey for `user-1` up to, not including, the finish. */
const startAdding = (harness: CeremonyHarness, overrides: SoftRegisterOverrides = {}) =>
  Effect.gen(function* () {
    harness.store.usernames.set('user-1', 'Ann');
    const challenge = yield* beginAddPasskey('user-1');
    const { response, credential } = yield* Effect.promise(() =>
      harness.authenticator.register(challenge.options, overrides),
    );
    return { input: { challengeId: challenge.challengeId, response }, credential };
  });

/** Flags: user present, user verified, backup eligible and backed up. */
const backedUpSignInFlags = 0x01 | 0x04 | 0x08 | 0x10;

/** The same, with attested credential data. */
const backedUpRegistrationFlags = backedUpSignInFlags | 0x40;

/** An ES256 COSE key is 77 bytes. */
const coseKeyLengthBytes = 77;

/**
 * The COSE public key of a registration, base64url. The software authenticator puts it at the end of the authenticator
 * data, which is the last entry of the attestation object.
 */
const publicKeyOf = (attestationObject: string): string => {
  const binary = atob(attestationObject.replaceAll('-', '+').replaceAll('_', '/'));
  return btoa(binary.slice(-coseKeyLengthBytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
};

describe('beginAddPasskey', () => {
  it.effect('excludes the passkeys of the user with their known transports', () => {
    const harness = createCeremonyHarness();
    store(
      harness,
      storedPasskey(firstId, { transports: ['internal', 'carrier-pigeon', 'usb'] }),
      storedPasskey(secondId),
      storedPasskey(otherId, { userId: 'user-2' }),
    );
    harness.store.usernames.set('user-1', 'Ann');

    return Effect.gen(function* () {
      const { options } = yield* beginAddPasskey('user-1');
      const excluded = options.excludeCredentials ?? [];

      assert.deepStrictEqual(
        excluded.map((entry) => entry.id).toSorted(),
        [firstId, secondId].toSorted(),
      );
      assert.deepStrictEqual(
        [...(excluded.find((entry) => entry.id === firstId)?.transports ?? [])],
        ['internal', 'usb'],
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('names the user in the options', () => {
    const harness = createCeremonyHarness();
    harness.store.usernames.set('user-1', 'Ann');

    return Effect.gen(function* () {
      const { challengeId, options } = yield* beginAddPasskey('user-1');

      assert.match(challengeId, uuidPattern);
      assert.strictEqual(options.user.id, encodeBase64URLText('user-1'));
      assert.strictEqual(options.user.name, 'Ann');
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('stores an add entry for the user', () => {
    const harness = createCeremonyHarness();
    harness.store.usernames.set('user-1', 'Ann');

    return Effect.gen(function* () {
      yield* TestClock.setTime(startTime);
      const challenge = yield* beginAddPasskey('user-1');

      assert.deepStrictEqual(harness.storedChallenges, [
        {
          challengeId: challenge.challengeId,
          entry: {
            purpose: 'add',
            challenge: challenge.options.challenge,
            expiresAt: startTime + challengeTimeToLiveMilliseconds,
            userId: 'user-1',
          },
        },
      ]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('dies for an unknown user and stores no challenge', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      yield* defectOf(beginAddPasskey('nobody'));

      assert.deepStrictEqual(harness.storedChallenges, []);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('finishAddPasskey', () => {
  it.effect('refuses the challenge of another user and stores nothing', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { input } = yield* startAdding(harness);

      const tag = yield* failureTagOf(finishAddPasskey('user-2', input));

      assert.strictEqual(tag, 'PasskeyChallengeInvalid');
      assert.deepStrictEqual(writeCalls(harness.store), []);
      assert.strictEqual(harness.store.passkeys.size, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('runs recheck, findPasskey and createPasskey in that order in one run', () => {
    const harness = createCeremonyHarness();
    const rechecks: { run: string | undefined; callsMade: number }[] = [];

    return Effect.gen(function* () {
      const { input } = yield* startAdding(harness);
      const callsBefore = harness.store.calls.length;

      yield* finishAddPasskey(
        'user-1',
        input,
        Effect.gen(function* () {
          rechecks.push({ run: yield* CurrentRun, callsMade: harness.store.calls.length });
        }),
      );

      assert.deepStrictEqual(rechecks, [{ run: 'user-1', callsMade: callsBefore }]);
      assert.deepStrictEqual(harness.store.calls.slice(callsBefore), [
        { method: 'findPasskey', run: 'user-1' },
        { method: 'createPasskey', run: 'user-1' },
      ]);
      assert.deepStrictEqual(harness.runs, ['user-1']);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('returns the error of a failing recheck and stores nothing', () => {
    const harness = createCeremonyHarness();
    const revoked = new Revoked();

    return Effect.gen(function* () {
      const { input } = yield* startAdding(harness);

      const failure = yield* Effect.flip(finishAddPasskey('user-1', input, Effect.fail(revoked)));

      assert.strictEqual(failure, revoked);
      assert.deepStrictEqual(writeCalls(harness.store), []);
      assert.strictEqual(harness.store.passkeys.size, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('returns the error of a failing recheck also for a duplicate credential', () => {
    const harness = createCeremonyHarness();
    const revoked = new Revoked();

    return Effect.gen(function* () {
      const { input, credential } = yield* startAdding(harness);
      const existing = storedPasskey(credential.id, { userId: 'user-2' });
      store(harness, existing);

      const failure = yield* Effect.flip(finishAddPasskey('user-1', input, Effect.fail(revoked)));

      assert.strictEqual(failure, revoked);
      assert.deepStrictEqual([...harness.store.passkeys.values()], [existing]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('returns the public passkey and stores it under the trimmed name', () => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      yield* TestClock.setTime(startTime);
      const { input, credential } = yield* startAdding(harness);

      const passkey = yield* finishAddPasskey('user-1', { ...input, name: '  Laptop \n' });

      assert.deepStrictEqual(passkey, {
        credentialId: credential.id,
        name: 'Laptop',
        createdAt: startTime,
        lastUsedAt: null,
        backedUp: false,
      });
      const stored = harness.store.passkeys.get(credential.id);
      assert.strictEqual(stored?.name, 'Laptop');
      assert.strictEqual(stored?.userId, 'user-1');
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('stores the whole verified passkey, which can then sign in', () => {
    const harness = createCeremonyHarness();
    const signInTime = startTime + 10_000;

    return Effect.gen(function* () {
      yield* TestClock.setTime(startTime);
      const { input, credential } = yield* startAdding(harness, {
        flags: backedUpRegistrationFlags,
        transports: ['internal', 'carrier-pigeon', 'usb'],
      });

      const added = yield* finishAddPasskey('user-1', input);

      assert.deepStrictEqual(added, {
        credentialId: credential.id,
        name: 'Passkey',
        createdAt: startTime,
        lastUsedAt: null,
        backedUp: true,
      });
      // What createPasskey gets is a VerifiedPasskey, and the memory store keeps it as it is.
      const verified: VerifiedPasskey = {
        userId: 'user-1',
        credentialId: credential.id,
        publicKey: publicKeyOf(input.response.response.attestationObject),
        counter: 0,
        transports: ['internal', 'usb'],
        backedUp: true,
        userVerified: true,
        name: 'Passkey',
        createdAt: startTime,
        lastUsedAt: null,
      };
      assert.deepStrictEqual(harness.store.passkeys.get(credential.id), verified);

      yield* TestClock.setTime(signInTime);
      const challenge = yield* beginAuthentication();
      const response = yield* Effect.promise(() =>
        harness.authenticator.authenticate(challenge.options, credential, {
          flags: backedUpSignInFlags,
        }),
      );
      const signedIn = yield* finishAuthentication(
        { challengeId: challenge.challengeId, response },
        (passkey) => Effect.succeed(passkey),
      );

      assert.strictEqual(signedIn.userId, 'user-1');
      assert.strictEqual(signedIn.credentialId, credential.id);
      assert.strictEqual(signedIn.counter, 1);
      assert.strictEqual(signedIn.lastUsedAt, signInTime);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect.each([
    { label: 'missing', nameInput: {} },
    { label: 'empty', nameInput: { name: '' } },
    { label: 'only white space', nameInput: { name: '  \t ' } },
  ])('uses the default name when the name is $label', ({ nameInput }) => {
    const harness = createCeremonyHarness();

    return Effect.gen(function* () {
      const { input, credential } = yield* startAdding(harness);

      const passkey = yield* finishAddPasskey('user-1', { ...input, ...nameInput });

      assert.strictEqual(passkey.name, 'Passkey');
      assert.strictEqual(harness.store.passkeys.get(credential.id)?.name, 'Passkey');
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('uses the configured defaultPasskeyName', () => {
    const harness = createCeremonyHarness({ settings: { defaultPasskeyName: 'Security key' } });

    return Effect.gen(function* () {
      const { input } = yield* startAdding(harness);

      const passkey = yield* finishAddPasskey('user-1', input);

      assert.strictEqual(passkey.name, 'Security key');
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('listPasskeys', () => {
  it.effect('lists only the passkeys of the user, by createdAt and then credential ID', () => {
    const harness = createCeremonyHarness();
    store(
      harness,
      storedPasskey('b', { createdAt: 20 }),
      storedPasskey('z', { createdAt: 10, name: 'Phone', lastUsedAt: 15, backedUp: true }),
      storedPasskey('a', { createdAt: 20 }),
      storedPasskey('x', { userId: 'user-2', createdAt: 1 }),
    );

    return Effect.gen(function* () {
      const passkeys = yield* listPasskeys('user-1');

      // The exact key sets also prove that only the five public fields are listed.
      assert.deepStrictEqual(
        [...passkeys],
        [
          { credentialId: 'z', name: 'Phone', createdAt: 10, lastUsedAt: 15, backedUp: true },
          { credentialId: 'a', name: 'Passkey', createdAt: 20, lastUsedAt: null, backedUp: false },
          { credentialId: 'b', name: 'Passkey', createdAt: 20, lastUsedAt: null, backedUp: false },
        ],
      );
    }).pipe(Effect.provide(harness.layer));
  });
});

/** A host's `onRemoved` that counts the passkeys it is told about. */
const createRemovalHook = () => {
  const removed: { readonly userId: string; readonly credentialId: string }[] = [];
  const onRemoved = (passkey: { readonly userId: string; readonly credentialId: string }) =>
    Effect.sync(() => {
      removed.push(passkey);
    });
  return { removed, onRemoved };
};

describe('removePasskey', () => {
  it.effect('runs recheck, deletePasskey and onRemoved in that order in one run', () => {
    const harness = createCeremonyHarness();
    store(harness, storedPasskey('a'), storedPasskey('b'));
    const steps: { step: string; run: string | undefined; calls: string[] }[] = [];
    const note = (step: string) =>
      Effect.gen(function* () {
        steps.push({
          step,
          run: yield* CurrentRun,
          calls: harness.store.calls.map((call) => call.method),
        });
      });
    const removed: { readonly userId: string; readonly credentialId: string }[] = [];

    return Effect.gen(function* () {
      yield* removePasskey('user-1', 'a', note('recheck'), (passkey) =>
        Effect.suspend(() => {
          removed.push(passkey);
          return note('onRemoved');
        }),
      );

      assert.deepStrictEqual(steps, [
        { step: 'recheck', run: 'user-1', calls: [] },
        { step: 'onRemoved', run: 'user-1', calls: ['deletePasskey'] },
      ]);
      assert.deepStrictEqual(removed, [{ userId: 'user-1', credentialId: 'a' }]);
      assert.deepStrictEqual(harness.store.calls, [{ method: 'deletePasskey', run: 'user-1' }]);
      assert.deepStrictEqual(harness.runs, ['user-1']);
      assert.deepStrictEqual([...harness.store.passkeys.keys()], ['b']);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect.each([
    { label: 'an unknown ID', userId: 'user-1', credentialId: 'missing' },
    { label: 'the passkey of another user', userId: 'user-2', credentialId: 'a' },
  ])('fails with PasskeyUnknownCredential for $label', ({ userId, credentialId }) => {
    const harness = createCeremonyHarness();
    store(harness, storedPasskey('a'), storedPasskey('b'));
    const { removed, onRemoved } = createRemovalHook();

    return Effect.gen(function* () {
      const tag = yield* failureTagOf(removePasskey(userId, credentialId, Effect.void, onRemoved));

      assert.strictEqual(tag, 'PasskeyUnknownCredential');
      assert.deepStrictEqual([...harness.store.passkeys.keys()], ['a', 'b']);
      assert.deepStrictEqual(removed, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('fails with PasskeyLastCredential for the only passkey by default', () => {
    const harness = createCeremonyHarness();
    store(harness, storedPasskey('a'), storedPasskey('x', { userId: 'user-2' }));
    const { removed, onRemoved } = createRemovalHook();

    return Effect.gen(function* () {
      const tag = yield* failureTagOf(removePasskey('user-1', 'a', Effect.void, onRemoved));

      assert.strictEqual(tag, 'PasskeyLastCredential');
      assert.deepStrictEqual([...harness.store.passkeys.keys()], ['a', 'x']);
      assert.deepStrictEqual(removed, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('removes the only passkey with keepLastPasskey false', () => {
    const harness = createCeremonyHarness({ settings: { keepLastPasskey: false } });
    store(harness, storedPasskey('a'));
    const { removed, onRemoved } = createRemovalHook();

    return Effect.gen(function* () {
      yield* removePasskey('user-1', 'a', Effect.void, onRemoved);

      assert.strictEqual(harness.store.passkeys.size, 0);
      assert.deepStrictEqual(removed, [{ userId: 'user-1', credentialId: 'a' }]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('returns the error of a failing recheck and removes nothing', () => {
    const harness = createCeremonyHarness();
    store(harness, storedPasskey('a'), storedPasskey('b'));
    const { removed, onRemoved } = createRemovalHook();
    const revoked = new Revoked();

    return Effect.gen(function* () {
      const failure = yield* Effect.flip(
        removePasskey('user-1', 'a', Effect.fail(revoked), onRemoved),
      );

      assert.strictEqual(failure, revoked);
      assert.deepStrictEqual(writeCalls(harness.store), []);
      assert.deepStrictEqual([...harness.store.passkeys.keys()], ['a', 'b']);
      assert.deepStrictEqual(removed, []);
    }).pipe(Effect.provide(harness.layer));
  });
});

describe('a store that answers what the port does not allow', () => {
  it.effect('dies, naming createPasskey, when it answers undefined', () => {
    const harness = createCeremonyHarness({
      storeOverrides: {
        createPasskey: () => Effect.succeed(undefined as unknown as CreatePasskeyResult),
      },
    });

    return Effect.gen(function* () {
      const { input } = yield* startAdding(harness);

      const defect = yield* defectOf(finishAddPasskey('user-1', input));

      assert.instanceOf(defect, Error);
      assert.include((defect as Error).message, 'createPasskey');
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect('dies, naming deletePasskey, when it answers undefined', () => {
    const harness = createCeremonyHarness({
      storeOverrides: {
        deletePasskey: () => Effect.succeed(undefined as unknown as DeletePasskeyResult),
      },
    });
    store(harness, storedPasskey('a'), storedPasskey('b'));
    const { removed, onRemoved } = createRemovalHook();

    return Effect.gen(function* () {
      const defect = yield* defectOf(removePasskey('user-1', 'a', Effect.void, onRemoved));

      assert.instanceOf(defect, Error);
      assert.include((defect as Error).message, 'deletePasskey');
      assert.deepStrictEqual(removed, []);
    }).pipe(Effect.provide(harness.layer));
  });
});
