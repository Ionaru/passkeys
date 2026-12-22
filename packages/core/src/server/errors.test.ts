import { expect, test } from 'vitest';

import {
  PasskeyAlreadyRegistered,
  PasskeyChallengeInvalid,
  PasskeyChallengeNotOwned,
  PasskeyCredentialIdTooLong,
  PasskeyError,
  PasskeyMissingCredentialId,
  PasskeyNoneRegistered,
  PasskeyUnknownCredential,
  PasskeyVerificationFailed,
} from './errors.ts';

const errorClasses = [
  { ErrorClass: PasskeyChallengeInvalid, className: 'PasskeyChallengeInvalid', status: 400 },
  { ErrorClass: PasskeyChallengeNotOwned, className: 'PasskeyChallengeNotOwned', status: 401 },
  { ErrorClass: PasskeyMissingCredentialId, className: 'PasskeyMissingCredentialId', status: 401 },
  { ErrorClass: PasskeyCredentialIdTooLong, className: 'PasskeyCredentialIdTooLong', status: 401 },
  { ErrorClass: PasskeyVerificationFailed, className: 'PasskeyVerificationFailed', status: 401 },
  { ErrorClass: PasskeyUnknownCredential, className: 'PasskeyUnknownCredential', status: 404 },
  { ErrorClass: PasskeyNoneRegistered, className: 'PasskeyNoneRegistered', status: 404 },
  { ErrorClass: PasskeyAlreadyRegistered, className: 'PasskeyAlreadyRegistered', status: 409 },
];

test.each(errorClasses)(
  '$className is a PasskeyError with its class name as tag and name, and status $status',
  ({ ErrorClass, className, status }) => {
    const error = new ErrorClass();

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(PasskeyError);
    expect(error._tag).toBe(className);
    expect(error.name).toBe(className);
    expect(error.status).toBe(status);
    expect(error.message).not.toBe('');
    expect(error.cause).toBeUndefined();
  },
);

test.each(errorClasses)('$className keeps the cause it is given', ({ ErrorClass }) => {
  const cause = new Error('underlying failure');

  expect(new ErrorClass({ cause }).cause).toBe(cause);
});
