import { Context, Effect, Layer } from 'effect';

import { PasskeyUnitOfWork } from '../server/unit-of-work.ts';

/** The user ID of the unit of work that is running, or undefined outside one. */
export const CurrentRun: Context.Reference<string | undefined> = Context.Reference<
  string | undefined
>('test-support/CurrentRun', { defaultValue: () => undefined });

/** A unit of work that remembers the user ID of every run and provides it as `CurrentRun`. It undoes nothing. */
export function createRecordingUnitOfWork(): {
  readonly layer: Layer.Layer<PasskeyUnitOfWork>;
  readonly runs: ReadonlyArray<string>;
} {
  const runs: string[] = [];
  const layer = Layer.succeed(PasskeyUnitOfWork)({
    run: (userId, effect) =>
      Effect.suspend(() => {
        runs.push(userId);
        return effect;
      }).pipe(Effect.provideService(CurrentRun, userId)),
  });
  return { layer, runs };
}
