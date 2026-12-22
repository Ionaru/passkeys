import * as browserLibrary from '@simplewebauthn/browser';
import { expect, expectTypeOf, test } from 'vitest';

import * as entryPoint from '@ionaru/passkeys/client';
import type {
  CeremonyResult,
  PasskeyClient,
  PasskeyClientConfig,
  PasskeyEndpointConfig,
  PasskeyPaths,
  WebAuthnErrorCode,
} from '@ionaru/passkeys/client';

test('the client entry point exports exactly the documented values', () => {
  expect(Object.keys(entryPoint).toSorted()).toStrictEqual(
    [
      'CeremonyResultTag',
      'PasskeyFailure',
      'PasskeyRequestError',
      'WebAuthnError',
      'createPasskey',
      'createPasskeyClient',
      'passkeysSupported',
      'toPasskeyFailure',
      'usePasskey',
    ].toSorted(),
  );
});

test('WebAuthnError is the class of the browser library', () => {
  expect(entryPoint.WebAuthnError).toBe(browserLibrary.WebAuthnError);
});

test('the client entry point exports the documented types', () => {
  expectTypeOf<PasskeyClientConfig>().toEqualTypeOf<PasskeyEndpointConfig>();
  expectTypeOf<PasskeyPaths>().toHaveProperty('addPasskey');
  expectTypeOf<PasskeyClient>().toHaveProperty('register');
  expectTypeOf<CeremonyResult<string>>().toHaveProperty('_tag');
  expectTypeOf<WebAuthnErrorCode>().toExtend<string>();
  expectTypeOf<entryPoint.PasskeyFailure>().toEqualTypeOf<
    'cancelled' | 'already_registered' | 'unsupported' | 'misconfigured' | 'failed'
  >();
  expectTypeOf<entryPoint.CeremonyResultTag>().toEqualTypeOf<'Ok' | 'Failed'>();
});

test('passkeys are not supported in Node', () => {
  expect(entryPoint.passkeysSupported()).toBe(false);
});
