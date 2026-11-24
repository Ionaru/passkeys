import { expect, test } from 'vitest';

import { challengeTimeToLiveMilliseconds } from '@ionaru/passkeys';

test('challenge time to live is five minutes in milliseconds', () => {
  expect(challengeTimeToLiveMilliseconds).toBe(300_000);
});
