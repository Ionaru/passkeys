import { expect, test } from 'vitest';

import {
  CeremonyResultTag,
  createPasskey,
  createPasskeyClient,
  PasskeyFailure,
  PasskeyRequestError,
  passkeysSupported,
  toPasskeyFailure,
  usePasskey,
  WebAuthnError,
} from '@ionaru/passkeys/client';

test('passkey support matches the presence of PublicKeyCredential in this browser', () => {
  expect(passkeysSupported()).toBe(typeof PublicKeyCredential === 'function');
});

test('the client entry point loads with its exports in this browser', () => {
  for (const exported of [
    createPasskey,
    createPasskeyClient,
    PasskeyRequestError,
    toPasskeyFailure,
    usePasskey,
    WebAuthnError,
  ]) {
    expect(exported).toBeTypeOf('function');
  }
  expect(PasskeyFailure).toBeTypeOf('object');
  expect(CeremonyResultTag).toBeTypeOf('object');
});
