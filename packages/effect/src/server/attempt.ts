import { type MaybePromise, PasskeyError } from '@ionaru/passkeys/server';
import { Effect } from 'effect';

const maximumLoggedReasonCharacters = 300;

/** The reason can quote the client's input, so keep it short and on one line. */
function describeReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.slice(0, maximumLoggedReasonCharacters).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ');
}

/** Logs why the server refuses a ceremony, and fails with `refusal`, which does not carry that reason. */
export const refuse = <Refusal extends { readonly _tag: string }>(
  refusal: Refusal,
  reason: unknown,
): Effect.Effect<never, Refusal> =>
  Effect.andThen(
    Effect.logWarning(`passkeys: ${refusal._tag}: ${describeReason(reason)}`),
    Effect.fail(refusal),
  );

/**
 * Runs a step of the core library. When the client is at fault, logs the reason and fails with `refusal`. Everything else
 * the step throws is a defect.
 */
export const attempt = <Result, Refusal extends { readonly _tag: string }>(
  step: () => MaybePromise<Result>,
  refusal: () => Refusal,
): Effect.Effect<Result, Refusal> =>
  Effect.tryPromise({ try: async () => await step(), catch: (error) => error }).pipe(
    Effect.catch((error) => {
      if (!(error instanceof PasskeyError)) {
        return Effect.die(error);
      }
      // An expired or used challenge is part of normal use, so it is not worth a warning.
      return error._tag === 'PasskeyChallengeInvalid' && error.cause === undefined
        ? Effect.fail(refusal())
        : refuse(refusal(), error.cause ?? error);
    }),
  );
