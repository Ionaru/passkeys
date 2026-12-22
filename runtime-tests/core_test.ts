import assert from 'node:assert';

import { challengeTimeToLiveMilliseconds } from '@ionaru/passkeys/server';
import { passkeysSupported } from '@ionaru/passkeys/client';

Deno.test('challenge time to live is 300000 milliseconds', () => {
  assert.strictEqual(challengeTimeToLiveMilliseconds, 300_000);
});

Deno.test('passkeys are not supported in Deno', () => {
  assert.strictEqual(passkeysSupported(), false);
});
