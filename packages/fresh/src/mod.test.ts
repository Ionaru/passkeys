import { expect, test } from 'vitest';

import { challengeTimeToLiveSeconds } from '@ionaru/fresh-passkeys';

test('challenge time to live is 300 seconds', () => {
  expect(challengeTimeToLiveSeconds).toBe(300);
});
