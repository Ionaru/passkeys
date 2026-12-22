import assert from 'node:assert';

import { App } from 'jsr:@fresh/core@^2.3.3';

import { createMemoryChallengeStore, passkeyAuth } from '@ionaru/fresh-passkeys/server';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';

import { createMemoryPasskeyStore } from '../packages/core/src/server/test-support/memory-passkey-store.ts';

const origin = 'https://example.com';
const rpId = 'example.com';

Deno.test('a Fresh app with passkeyAuth answers a registration and a sign-in', async () => {
  const store = createMemoryPasskeyStore();
  const app = passkeyAuth(new App<Record<string, unknown>>(), {
    rpId,
    rpName: 'Example',
    expectedOrigin: origin,
    store,
    challenges: createMemoryChallengeStore(),
    getSessionUserId: () => null,
    onRegistered: ({ pendingUserId, username: _username, ...credential }) => {
      store.createPasskey({ userId: pendingUserId, ...credential });
      return Response.json({ userId: pendingUserId }, { status: 201 });
    },
    onAuthenticated: (userId) => Response.json({ user: { userId } }),
  });
  const handler = app.handler();
  const send = (path: string, body?: unknown): Promise<Response> =>
    handler(
      new Request(
        new URL(path, origin),
        body === undefined
          ? {}
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            },
      ),
    );
  const authenticator = createSoftAuthenticator({ origin, rpId });

  const signUp = await (await send('/api/auth/register?username=ada')).json();
  const { response, credential } = await authenticator.register(signUp.options);
  const registered = await send('/api/auth/register', {
    challengeId: signUp.challengeId,
    username: 'ada',
    credential: response,
  });
  assert.strictEqual(registered.status, 201);
  const { userId } = await registered.json();

  const signIn = await (await send('/api/auth/authenticate')).json();
  const signedIn = await send('/api/auth/authenticate', {
    challengeId: signIn.challengeId,
    credential: await authenticator.authenticate(signIn.options, credential),
  });
  assert.strictEqual(signedIn.status, 200);
  assert.deepStrictEqual(await signedIn.json(), { user: { userId } });
});
