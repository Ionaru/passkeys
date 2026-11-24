import type { Duration } from 'effect';
import { expectTypeOf, test } from 'vitest';

import { challengeTimeToLive } from '@ionaru/effect-passkeys';

test('challengeTimeToLive is exactly a Duration', () => {
  expectTypeOf(challengeTimeToLive).toEqualTypeOf<Duration.Duration>();
});
