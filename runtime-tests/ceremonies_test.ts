import assert from 'node:assert';

import { createMemoryChallengeStore, createPasskeyRoutes } from '@ionaru/passkeys/server';
import type { PasskeyRoute } from '@ionaru/passkeys/server';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';

import { createMemoryPasskeyStore } from '../packages/core/src/server/test-support/memory-passkey-store.ts';

const origin = 'https://example.com';
const rpId = 'example.com';

function createHost(): (method: 'GET' | 'POST', url: string, body?: unknown) => Promise<Response> {
  const store = createMemoryPasskeyStore();
  const routes: readonly PasskeyRoute<null>[] = createPasskeyRoutes<null>({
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
  return async (method, url, body) => {
    const request = new Request(new URL(url, origin), {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const route = routes.find(
      (candidate) =>
        candidate.method === method && candidate.path === new URL(request.url).pathname,
    );
    assert.ok(route);
    return await route.handle(request, null);
  };
}

Deno.test('a visitor signs up and signs in, and a used challenge is refused', async () => {
  const send = createHost();
  const authenticator = createSoftAuthenticator({ origin, rpId });

  const signUp = await (await send('GET', '/api/auth/register?username=ada')).json();
  const { response, credential } = await authenticator.register(signUp.options);
  const registered = await send('POST', '/api/auth/register', {
    challengeId: signUp.challengeId,
    username: 'ada',
    credential: response,
  });
  assert.strictEqual(registered.status, 201);
  const { userId } = await registered.json();

  const signIn = await (await send('GET', '/api/auth/authenticate')).json();
  const finish = {
    challengeId: signIn.challengeId,
    credential: await authenticator.authenticate(signIn.options, credential),
  };
  const signedIn = await send('POST', '/api/auth/authenticate', finish);
  assert.strictEqual(signedIn.status, 200);
  assert.deepStrictEqual(await signedIn.json(), { user: { userId } });

  const replayed = await send('POST', '/api/auth/authenticate', finish);
  assert.strictEqual(replayed.status, 400);
});
