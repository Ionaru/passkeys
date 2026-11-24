import assert from 'node:assert';

import { challengeTimeToLiveMilliseconds } from '@ionaru/passkeys';
import { isWebAuthnAvailable } from '@ionaru/passkeys/client';

Deno.test('challenge time to live is 300000 milliseconds', () => {
  assert.strictEqual(challengeTimeToLiveMilliseconds, 300_000);
});

Deno.test('WebAuthn is not available in Deno', () => {
  assert.strictEqual(isWebAuthnAvailable(), false);
});
