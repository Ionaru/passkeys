import { expect, test } from 'vitest';

import { passkeyErrorStatus } from '../api/errors.ts';
import type { PasskeyErrorTag } from '../api/errors.ts';
import { describeErrorForLog, PasskeyError } from './errors.ts';

// The statuses themselves are pinned in api/mod.test.ts.
test.each(Object.entries(passkeyErrorStatus))(
  '%s is a PasskeyError with that tag and name, and status %i',
  (tag, status) => {
    const error = new PasskeyError(tag as PasskeyErrorTag);

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(PasskeyError);
    expect(error._tag).toBe(tag);
    expect(error.name).toBe(tag);
    expect(error.status).toBe(status);
    expect(error.message).not.toBe('');
    expect(error.cause).toBeUndefined();
  },
);

test.each([
  { what: 'an error', error: new Error('The signature is not valid') },
  { what: 'a text', error: 'The signature is not valid' },
])('$what is described for a log by its text', ({ error }) => {
  expect(describeErrorForLog(error)).toBe('The signature is not valid');
});

test.each(['\n', '\r', '\t', '\u0000', '\u001B', '\u007F', '\u2028', '\u2029'])(
  'Security: the character %j is written as a space in a log',
  (character) => {
    expect(describeErrorForLog(new Error(`one${character}two`))).toBe('one two');
  },
);

test('Security: every run of line breaks and control characters in a text becomes one space', () => {
  const error = new Error('one\r\ntwo\u2028three\u2029four\u001Bfive');

  expect(describeErrorForLog(error)).toBe('one two three four five');
});

test('a text for a log is cut to 300 characters', () => {
  const error = new Error(`${'a'.repeat(300)}${'b'.repeat(50)}`);

  expect(describeErrorForLog(error)).toBe('a'.repeat(300));
});
