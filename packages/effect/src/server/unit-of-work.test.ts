import { assert, describe, it } from '@effect/vitest';
import { Data, Effect, Exit, Fiber, Result } from 'effect';

import { PasskeyUnitOfWork } from './unit-of-work.ts';

const runExit = <Success, Failure>(effect: Effect.Effect<Success, Failure>) =>
  Effect.gen(function* () {
    const unitOfWork = yield* PasskeyUnitOfWork;
    return yield* Effect.exit(unitOfWork.run('user-1', effect));
  }).pipe(Effect.provide(PasskeyUnitOfWork.none));

/** Every way an effect can end, short of an interruption. */
const outcomes = [
  { label: 'success', effect: Effect.succeed({ saved: true }) },
  { label: 'failure', effect: Effect.fail({ reason: 'refused' }) },
  { label: 'defect', effect: Effect.die(new Error('broken')) },
];

describe('PasskeyUnitOfWork.none', () => {
  it.effect.each(outcomes)('returns the $label of the effect unchanged', ({ effect }) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* runExit<unknown, unknown>(effect), yield* Effect.exit(effect));
    }),
  );

  it.effect('finishes the effect when the request is interrupted', () =>
    Effect.gen(function* () {
      let finished = false;
      const work = Effect.andThen(
        Effect.yieldNow,
        Effect.sync(() => {
          finished = true;
        }),
      );
      const fiber = yield* Effect.forkChild(runExit(work), { startImmediately: true });

      yield* Fiber.interrupt(fiber);

      assert.isTrue(finished);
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
  it.effect.each(outcomes)(
    'lets the transaction of the user see the $label of the effect and returns it unchanged',
    ({ effect }) =>
      Effect.gen(function* () {
        const transaction = createTransaction();
        const expected = yield* Effect.exit(effect);

        const exit = yield* Effect.exit(
          transaction.unitOfWork.run<unknown, unknown, never>('user-7', effect),
        );

        assert.deepStrictEqual(exit, expected);
        assert.deepStrictEqual(transaction.userIds, ['user-7']);
        assert.deepStrictEqual(transaction.outcomes.map(Exit.isSuccess), [
          Exit.isSuccess(expected),
        ]);
        assert.deepStrictEqual(transaction.outcomes.map(Exit.hasFails), [Exit.hasFails(expected)]);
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
