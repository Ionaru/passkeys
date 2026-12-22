import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { createPasskeyClient, PasskeyRequestError } from '@ionaru/qwik-passkeys/client';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';
import type { SoftCredential } from '@ionaru/passkeys/testing';

import { createPasskeyHost, origin, rpId } from '../test-support/passkey-host.ts';

const authenticator = createSoftAuthenticator({ origin, rpId });
let heldCredential: SoftCredential | undefined;

// The browser prompts are answered by the software authenticator. The library is a dependency of core, so the mock
// names the file that core loads.
vi.mock(
  '../../../core/node_modules/@simplewebauthn/browser/src/index.js',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    browserSupportsWebAuthn: (): boolean => true,
    startRegistration: async ({ optionsJSON }: { optionsJSON: { challenge: string } }) => {
      const { response, credential } = await authenticator.register(optionsJSON);
      heldCredential = credential;
      return response;
    },
    startAuthentication: async ({ optionsJSON }: { optionsJSON: { challenge: string } }) => {
      if (heldCredential === undefined) {
        throw new Error('The authenticator holds no passkey.');
      }
      return authenticator.authenticate(optionsJSON, heldCredential);
    },
  }),
);

beforeEach(() => {
  const host = createPasskeyHost();
  vi.stubGlobal('fetch', (input: string, settings?: RequestInit) => {
    const headers = new Headers(settings?.headers);
    // A browser adds this to a POST, and Qwik Router refuses one without it.
    if (settings?.method === 'POST') {
      headers.set('origin', origin);
    }
    return host.send(new Request(new URL(input, origin), { ...settings, headers }));
  });
  heldCredential = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('the client registers and signs in against the app', async () => {
  const client = createPasskeyClient();

  const { userId } = await client.register('ada');
  const signedIn = await client.login();

  expect(userId).toEqual(expect.any(String));
  expect(signedIn).toEqual({ user: { userId } });
});

test('a request that the app refuses rejects with a PasskeyRequestError', async () => {
  const client = createPasskeyClient();

  const refusal = await client.login().catch((error: unknown) => error);

  expect(refusal).toBeInstanceOf(PasskeyRequestError);
  expect(refusal).toMatchObject({ status: 404, _tag: 'PasskeyNoneRegistered' });
});
