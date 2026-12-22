import { expect, test } from 'vitest';

import { describeErrorForLog, PasskeyError } from './errors.ts';

const errorClasses = [
  { tag: 'PasskeyChallengeInvalid' as const, status: 400 },
  { tag: 'PasskeyChallengeNotOwned' as const, status: 401 },
  { tag: 'PasskeyMissingCredentialId' as const, status: 401 },
  { tag: 'PasskeyCredentialIdTooLong' as const, status: 401 },
  { tag: 'PasskeyVerificationFailed' as const, status: 401 },
  { tag: 'PasskeyUnknownCredential' as const, status: 404 },
  { tag: 'PasskeyNoneRegistered' as const, status: 404 },
  { tag: 'PasskeyAlreadyRegistered' as const, status: 409 },
];

test.each(errorClasses)(
  '$tag is a PasskeyError with that tag and name, and status $status',
  ({ tag, status }) => {
    const error = new PasskeyError(tag);

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(PasskeyError);
    expect(error._tag).toBe(tag);
    expect(error.name).toBe(tag);
    expect(error.status).toBe(status);
    expect(error.message).not.toBe('');
    expect(error.cause).toBeUndefined();
  },
);

test.each(errorClasses)('$tag keeps the cause it is given', ({ tag }) => {
  const cause = new Error('underlying failure');

  expect(new PasskeyError(tag, { cause }).cause).toBe(cause);
});

test.each([
  { what: 'an error', error: new Error('The signature is not valid') },
  { what: 'a text', error: 'The signature is not valid' },
])('$what is described for a log by its text', ({ error }) => {
  expect(describeErrorForLog(error)).toBe('The signature is not valid');
});

test('Security: a long text with line breaks is one short line in a log', () => {
  const text = `one\r\ntwo\u2028three\u2029four\u001B${'a'.repeat(400)}`;

  const line = describeErrorForLog(new Error(text));

  expect(line).toMatch(/^one two three four a+$/);
  expect(line.length).toBeLessThanOrEqual(300);
});
