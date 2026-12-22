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

  it.effect('has an entry until expiresAt by the clock of Effect', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startMilliseconds);
      const challenges = yield* PasskeyChallenges;
      yield* challenges.put('first', registerEntry);
      yield* challenges.put('second', registerEntry);

      yield* TestClock.setTime(expiresAt - 1);
      assert.deepStrictEqual(yield* challenges.take('first'), Option.some(registerEntry));

      yield* TestClock.setTime(expiresAt);
      assert.deepStrictEqual(yield* challenges.take('second'), Option.none());
    }).pipe(Effect.provide(PasskeyChallenges.memory())),
  );

  it.effect('keeps no more entries than capacityPerPurpose', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startMilliseconds);
      const challenges = yield* PasskeyChallenges;
      yield* challenges.put('first', registerEntry);
      yield* challenges.put('second', registerEntry);

      assert.deepStrictEqual(yield* challenges.take('first'), Option.none());
      assert.deepStrictEqual(yield* challenges.take('second'), Option.some(registerEntry));
    }).pipe(Effect.provide(PasskeyChallenges.memory({ capacityPerPurpose: 1 }))),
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
