import assert from 'node:assert';

import { createMemoryChallengeStore, passkeyAuth } from '@ionaru/qwik-passkeys/server';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';

import { createMemoryPasskeyStore } from '../packages/core/src/server/test-support/memory-passkey-store.ts';
import '../packages/qwik/src/test-support/deno-router-config.ts';
import { serverPlugins } from '../packages/qwik/src/test-support/router-config.ts';
import { send } from '../packages/qwik/src/test-support/send.ts';

const origin = 'https://example.com';
const rpId = 'example.com';

Deno.test('a Qwik app with passkeyAuth answers a registration', async () => {
  const store = createMemoryPasskeyStore();
  serverPlugins.push({
    onRequest: passkeyAuth({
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
    }),
  });
  const authenticator = createSoftAuthenticator({ origin, rpId });

  const signUp = await (await send(new Request(`${origin}/api/auth/register?username=ada`))).json();
  const { response, credential } = await authenticator.register(signUp.options);
  const registered = await send(
    new Request(`${origin}/api/auth/register`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        challengeId: signUp.challengeId,
        username: 'ada',
        credential: response,
      }),
    }),
  );

  assert.strictEqual(registered.status, 201);
  const { userId } = await registered.json();
  assert.strictEqual(store.passkeys.get(credential.id)?.userId, userId);
});
