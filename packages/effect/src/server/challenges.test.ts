import { assert, describe, it } from '@effect/vitest';
import type { ChallengeEntry } from '@ionaru/passkeys/server';
import { Effect, Exit, Option, Result } from 'effect';
import { TestClock } from 'effect/testing';

import { PasskeyChallenges } from './challenges.ts';

const startMilliseconds = 1_000_000;
const expiresAt = startMilliseconds + 300_000;

const registerEntry: ChallengeEntry = {
  purpose: 'register',
  challenge: 'register-challenge',
  expiresAt,
  userId: 'user-1',
  username: 'ann',
};

const addEntry: ChallengeEntry = {
  purpose: 'add',
  challenge: 'add-challenge',
  expiresAt,
  userId: 'user-1',
};

const authenticateEntry = (challenge: string): ChallengeEntry => ({
  purpose: 'authenticate',
  challenge,
  expiresAt,
});

describe('PasskeyChallenges.memory', () => {
  it.effect('gives an entry only once', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startMilliseconds);
      const challenges = yield* PasskeyChallenges;
      yield* challenges.put('first', registerEntry);

      assert.deepStrictEqual(yield* challenges.take('first'), Option.some(registerEntry));
      assert.deepStrictEqual(yield* challenges.take('first'), Option.none());
    }).pipe(Effect.provide(PasskeyChallenges.memory())),
  );

  it.effect('gives none for an unknown ID', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startMilliseconds);
      const challenges = yield* PasskeyChallenges;
      yield* challenges.put('first', registerEntry);

      assert.deepStrictEqual(yield* challenges.take('unknown'), Option.none());
    }).pipe(Effect.provide(PasskeyChallenges.memory())),
  );

  it.effect('has an entry 1 ms before expiresAt', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startMilliseconds);
      const challenges = yield* PasskeyChallenges;
      yield* challenges.put('first', registerEntry);

      yield* TestClock.setTime(expiresAt - 1);

      assert.deepStrictEqual(yield* challenges.take('first'), Option.some(registerEntry));
    }).pipe(Effect.provide(PasskeyChallenges.memory())),
  );

  it.effect('no longer has an entry at expiresAt', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startMilliseconds);
      const challenges = yield* PasskeyChallenges;
      yield* challenges.put('first', registerEntry);

      yield* TestClock.setTime(expiresAt);

      assert.deepStrictEqual(yield* challenges.take('first'), Option.none());
    }).pipe(Effect.provide(PasskeyChallenges.memory())),
  );

  it.effect('drops the oldest entry of a full purpose and none of another purpose', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startMilliseconds);
      const challenges = yield* PasskeyChallenges;
      yield* challenges.put('register', registerEntry);
      yield* challenges.put('add', addEntry);
      yield* challenges.put('first', authenticateEntry('first-challenge'));
      yield* challenges.put('second', authenticateEntry('second-challenge'));
      yield* challenges.put('third', authenticateEntry('third-challenge'));

      assert.deepStrictEqual(yield* challenges.take('first'), Option.none());
      assert.deepStrictEqual(
        yield* challenges.take('second'),
        Option.some(authenticateEntry('second-challenge')),
      );
      assert.deepStrictEqual(
        yield* challenges.take('third'),
        Option.some(authenticateEntry('third-challenge')),
      );
      assert.deepStrictEqual(yield* challenges.take('register'), Option.some(registerEntry));
      assert.deepStrictEqual(yield* challenges.take('add'), Option.some(addEntry));
    }).pipe(Effect.provide(PasskeyChallenges.memory({ capacityPerPurpose: 2 }))),
  );

  it.effect('starts every build of the layer empty', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startMilliseconds);
      const layer = PasskeyChallenges.memory();
      yield* Effect.gen(function* () {
        const challenges = yield* PasskeyChallenges;
        yield* challenges.put('first', registerEntry);
      }).pipe(Effect.provide(layer, { local: true }));

      const taken = yield* Effect.gen(function* () {
        const challenges = yield* PasskeyChallenges;
        return yield* challenges.take('first');
      }).pipe(Effect.provide(layer, { local: true }));

      assert.deepStrictEqual(taken, Option.none());
    }),
  );

  it.effect('dies with a TypeError for a capacity of 0', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.gen(function* () {
        return yield* PasskeyChallenges;
      }).pipe(Effect.provide(PasskeyChallenges.memory({ capacityPerPurpose: 0 })), Effect.exit);

      assert.instanceOf(Result.getOrThrow(Exit.findDefect(exit)), TypeError);
    }),
  );
});
