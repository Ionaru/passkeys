import { expect, test } from 'vitest';

import { isWebAuthnAvailable } from '@ionaru/passkeys/client';

test('WebAuthn is not available in Node', () => {
  expect(isWebAuthnAvailable()).toBe(false);
});
