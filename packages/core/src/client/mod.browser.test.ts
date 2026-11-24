import { expect, test } from 'vitest';

import { isWebAuthnAvailable } from '@ionaru/passkeys/client';

test('WebAuthn availability matches the presence of PublicKeyCredential in this browser', () => {
  expect(isWebAuthnAvailable()).toBe(typeof PublicKeyCredential === 'function');
});
