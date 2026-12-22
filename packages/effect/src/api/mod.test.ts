import { expect, test } from 'vitest';

import * as api from './mod.ts';

test('the api entry point exports exactly its values', () => {
  expect(Object.keys(api).sort()).toStrictEqual(
    [
      'PasskeyAlreadyRegistered',
      'PasskeyChallengeInvalid',
      'PasskeyLastCredential',
      'PasskeyUnknownCredential',
      'PasskeyVerificationFailed',
      'makePasskeyGroup',
      'AuthenticationChallengeSchema',
      'AuthenticationResponseSchema',
      'PasskeyNameSchema',
      'PasskeySchema',
      'RegistrationChallengeSchema',
      'RegistrationResponseSchema',
    ].sort(),
  );
});
