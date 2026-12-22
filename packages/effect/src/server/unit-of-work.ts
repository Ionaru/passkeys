import { Context, Effect, Layer } from 'effect';

/** How the host runs work that must happen completely or not at all. */
export interface PasskeyUnitOfWorkShape {
  /**
   * Runs the effect as one atomic unit, for example in a database transaction. Undo its writes when it fails, dies or is
   * interrupted, and pass that outcome on unchanged. `userId` is the user whose data it changes, for a host that locks per
   * user.
   */
  readonly run: <Success, Failure, Requirements>(
    userId: string,
    effect: Effect.Effect<Success, Failure, Requirements>,
  ) => Effect.Effect<Success, Failure, Requirements>;
}

const PasskeyUnitOfWorkBase: Context.ServiceClass<
  PasskeyUnitOfWork,
  '@ionaru/effect-passkeys/PasskeyUnitOfWork',
  PasskeyUnitOfWorkShape
> = Context.Service<PasskeyUnitOfWork, PasskeyUnitOfWorkShape>()(
  '@ionaru/effect-passkeys/PasskeyUnitOfWork',
);

/** Marks a failure of the effect inside a transaction, to tell it from a failure of the transaction itself. */
class EffectFailure<Failure> {
  readonly failure: Failure;

  constructor(failure: Failure) {
    this.failure = failure;
  }
}

/**
 * The host's transaction. Signing in, adding a passkey and removing one each run their writes in one unit, together with
 * the host's own hook.
 */
export class PasskeyUnitOfWork extends PasskeyUnitOfWorkBase {
  /**
   * Runs the effect as it is, without a transaction. When a hook fails, the counter or the removal that came before it
   * stays. A client that disconnects does not stop it halfway.
   */
  static readonly none: Layer.Layer<PasskeyUnitOfWork> = Layer.succeed(PasskeyUnitOfWork)({
    run: (_userId, effect) => Effect.uninterruptible(effect),
  });

  /**
   * Makes a unit of work from a function that runs an effect in a transaction and rolls back when it fails, such as
   * `(userId, effect) => sql.withTransaction(effect)`. A failure of the transaction itself becomes a defect. The effect's own
   * failure is passed on.
   */
  static readonly fromTransaction = <TransactionFailure>(
    transaction: <Success, Failure, Requirements>(
      userId: string,
      effect: Effect.Effect<Success, Failure, Requirements>,
    ) => Effect.Effect<Success, Failure | TransactionFailure, Requirements>,
  ): PasskeyUnitOfWorkShape => ({
    run: (userId, effect) =>
      transaction(
        userId,
        Effect.mapError(effect, (failure) => new EffectFailure(failure)),
      ).pipe(
        Effect.catch((error) =>
          error instanceof EffectFailure ? Effect.fail(error.failure) : Effect.die(error),
        ),
      ),
  });
}
