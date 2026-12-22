import { expect, test } from 'vitest';

import { passkeysSupported } from '@ionaru/passkeys/client';

test('passkey support matches the presence of PublicKeyCredential in this browser', () => {
  expect(passkeysSupported()).toBe(typeof PublicKeyCredential === 'function');
});
