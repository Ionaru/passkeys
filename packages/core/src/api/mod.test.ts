import { expect, test } from 'vitest';

import { passkeyErrorStatus, passkeyLimits } from '@ionaru/passkeys/api';

test('passkeyErrorStatus maps exactly the eight error tags to their HTTP statuses', () => {
  expect(passkeyErrorStatus).toStrictEqual({
    PasskeyChallengeInvalid: 400,
    PasskeyChallengeNotOwned: 401,
    PasskeyMissingCredentialId: 401,
    PasskeyCredentialIdTooLong: 401,
    PasskeyVerificationFailed: 401,
    PasskeyUnknownCredential: 404,
    PasskeyNoneRegistered: 404,
    PasskeyAlreadyRegistered: 409,
  });
});

test('passkeyLimits holds the documented upper bounds', () => {
  expect(passkeyLimits).toMatchObject({
    credentialIdBytes: 1023,
    userHandleBytes: 64,
    requestBodyBytes: 65_536,
    usernameCharacters: 256,
  });
});
