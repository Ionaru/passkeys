import { expect, test } from 'vitest';

import * as server from './mod.ts';

test('the server entry point exports exactly its values', () => {
  expect(Object.keys(server).sort()).toStrictEqual(
    [
      'beginAddPasskey',
      'beginAuthentication',
      'beginRegistration',
      'finishAddPasskey',
      'finishAuthentication',
      'finishRegistration',
      'listPasskeys',
      'removePasskey',
      'toPasskey',
      'PasskeyChallenges',
      'PasskeyConfig',
      'makePasskeyHandlers',
      'passkeyRouterConfig',
      'CreatePasskeyResult',
      'DeletePasskeyResult',
      'PasskeyStore',
      'PasskeyUnitOfWork',
    ].sort(),
  );
});
