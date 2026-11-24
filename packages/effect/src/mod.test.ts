import { it } from '@effect/vitest';
import { Duration, Effect } from 'effect';
import { expect } from 'vitest';

import { challengeTimeToLive } from '@ionaru/effect-passkeys';

it.effect('challenge time to live is 300000 milliseconds', () =>
  Effect.gen(function* () {
    const milliseconds = yield* Effect.succeed(Duration.toMillis(challengeTimeToLive));
    expect(milliseconds).toBe(300_000);
  }),
);
