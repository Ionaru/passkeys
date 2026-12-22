import { assert, describe, it } from '@effect/vitest';
import { Data, Effect, Exit, Result } from 'effect';

import { PasskeyUnitOfWork } from './unit-of-work.ts';

const runExit = <Success, Failure>(effect: Effect.Effect<Success, Failure>) =>
  Effect.gen(function* () {
    const unitOfWork = yield* PasskeyUnitOfWork;
    return yield* Effect.exit(unitOfWork.run('user-1', effect));
  }).pipe(Effect.provide(PasskeyUnitOfWork.none));

describe('PasskeyUnitOfWork.none', () => {
  it.effect('returns the success of the effect unchanged', () =>
    Effect.gen(function* () {
      const value = { saved: true };

      const exit = yield* runExit(Effect.succeed(value));

      assert.isTrue(Exit.isSuccess(exit));
      if (Exit.isSuccess(exit)) {
        assert.strictEqual(exit.value, value);
      }
    }),
  );

  it.effect('returns the failure of the effect unchanged', () =>
    Effect.gen(function* () {
      const failure = { reason: 'refused' };

      const exit = yield* runExit(Effect.fail(failure));

      assert.strictEqual(Result.getOrThrow(Exit.findError(exit)), failure);
      assert.isFalse(Exit.hasDies(exit));
    }),
  );

  it.effect('returns the defect of the effect unchanged', () =>
    Effect.gen(function* () {
      const defect = new Error('broken');

      const exit = yield* runExit(Effect.die(defect));

      assert.strictEqual(Result.getOrThrow(Exit.findDefect(exit)), defect);
      assert.isFalse(Exit.hasFails(exit));
    }),
  );
});

class TransactionFailed extends Data.TaggedError('TransactionFailed') {}

/**
 * A transaction that remembers the user IDs and how the effect ended inside it. With a `failure` it fails with that error
 * after the effect, however the effect ended, as a commit or rollback that goes wrong.
 */
const createTransaction = (options: { readonly failure?: TransactionFailed } = {}) => {
  const userIds: string[] = [];
  const outcomes: Exit.Exit<unknown, unknown>[] = [];
  const transaction = <Success, Failure, Requirements>(
    userId: string,
    effect: Effect.Effect<Success, Failure, Requirements>,
  ): Effect.Effect<Success, Failure | TransactionFailed, Requirements> => {
    const recorded = Effect.suspend(() => {
      userIds.push(userId);
      return effect;
    }).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          outcomes.push(exit);
        }),
      ),
    );
    const { failure } = options;
    return failure === undefined
      ? recorded
      : Effect.flatMap(Effect.exit(recorded), () => Effect.fail(failure));
  };
  return { userIds, outcomes, unitOfWork: PasskeyUnitOfWork.fromTransaction(transaction) };
};

describe('PasskeyUnitOfWork.fromTransaction', () => {
  it.effect('passes the user ID to the transaction and returns the success of the effect', () =>
    Effect.gen(function* () {
      const { userIds, outcomes, unitOfWork } = createTransaction();
      const value = { saved: true };

      const result = yield* unitOfWork.run('user-7', Effect.succeed(value));

      assert.strictEqual(result, value);
      assert.deepStrictEqual(userIds, ['user-7']);
      assert.deepStrictEqual(outcomes.map(Exit.isSuccess), [true]);
    }),
  );

  it.effect('lets the transaction see a failure and then fails with the same error', () =>
    Effect.gen(function* () {
      const { outcomes, unitOfWork } = createTransaction();
      const failure = { reason: 'refused' };

      const exit = yield* Effect.exit(unitOfWork.run('user-1', Effect.fail(failure)));

      assert.deepStrictEqual(outcomes.map(Exit.hasFails), [true]);
      assert.strictEqual(Result.getOrThrow(Exit.findError(exit)), failure);
      assert.isFalse(Exit.hasDies(exit));
    }),
  );

  it.effect.each([
    { label: 'after a successful effect', effect: Effect.succeed('saved') },
    { label: 'after a failed effect', effect: Effect.fail('refused') },
  ])('dies with the failure of the transaction itself $label', ({ effect }) =>
    Effect.gen(function* () {
      const failure = new TransactionFailed();
      const { unitOfWork } = createTransaction({ failure });

      const exit = yield* Effect.exit(unitOfWork.run('user-1', effect));

      assert.strictEqual(Result.getOrThrow(Exit.findDefect(exit)), failure);
      assert.isFalse(Exit.hasFails(exit));
    }),
  );

  it.effect('leaves a defect of the effect as it is', () =>
    Effect.gen(function* () {
      const { unitOfWork } = createTransaction();
      const defect = new Error('broken');

      const exit = yield* Effect.exit(unitOfWork.run('user-1', Effect.die(defect)));

      assert.strictEqual(Result.getOrThrow(Exit.findDefect(exit)), defect);
      assert.isFalse(Exit.hasFails(exit));
    }),
  );

  it.effect('leaves an interruption of the effect as it is', () =>
    Effect.gen(function* () {
      const { unitOfWork } = createTransaction();

      const exit = yield* Effect.exit(unitOfWork.run('user-1', Effect.interrupt));

      assert.isTrue(Exit.hasInterrupts(exit));
      assert.isFalse(Exit.hasDies(exit));
      assert.isFalse(Exit.hasFails(exit));
    }),
  );

  it.effect('keeps a failure of the effect that equals an error of the transaction', () =>
    Effect.gen(function* () {
      const { unitOfWork } = createTransaction();
      const failure = new TransactionFailed();

      const exit = yield* Effect.exit(unitOfWork.run('user-1', Effect.fail(failure)));

      assert.strictEqual(Result.getOrThrow(Exit.findError(exit)), failure);
      assert.isFalse(Exit.hasDies(exit));
    }),
  );
});
