import { expect, test } from 'vitest';

import * as entryPoint from '@ionaru/fresh-passkeys/client';
import * as core from '@ionaru/passkeys/client';

const reExported = [
  'createPasskeyClient',
  'PasskeyFailure',
  'PasskeyRequestError',
  'passkeysSupported',
  'toPasskeyFailure',
  'WebAuthnError',
] as const;

test('the client entry point exports exactly the documented values', () => {
  expect(Object.keys(entryPoint).toSorted()).toStrictEqual(reExported.toSorted());
});

test.each(reExported)('%s is the same object as in core', (name) => {
  expect(entryPoint[name]).toBe(core[name]);
});
