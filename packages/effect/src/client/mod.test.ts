import * as coreClient from '@ionaru/passkeys/client';
import { describe, expect, it } from 'vitest';

import * as client from './mod.ts';

const exportedNames = [
  'CeremonyResultTag',
  'createPasskey',
  'PasskeyFailure',
  'passkeysSupported',
  'toPasskeyFailure',
  'usePasskey',
  'WebAuthnError',
] as const;

describe('the client entry point', () => {
  it('exports exactly its values, without createPasskeyClient', () => {
    expect(Object.keys(client).sort()).toStrictEqual([...exportedNames].sort());
  });

  it.each(exportedNames)('exports the same %s as the core client', (name) => {
    expect(client[name]).toBeDefined();
    expect(client[name]).toBe(coreClient[name]);
  });
});
