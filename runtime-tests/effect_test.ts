import assert from 'node:assert';

import { Effect, Layer } from 'effect';
import { HttpRouter, HttpServer } from 'effect/http';
import { HttpApiBuilder } from 'effect/http-api';

import {
  makePasskeyHandlers,
  PasskeyChallenges,
  PasskeyConfig,
  passkeyRouterConfig,
  PasskeyUnitOfWork,
} from '@ionaru/effect-passkeys/server';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';

import { createMemoryPasskeyStore } from '../packages/effect/src/test-support/memory-passkey-store.ts';
import {
  SampleApi,
  SamplePasskeys,
  SampleSession,
  SampleUser,
} from '../packages/effect/src/test-support/sample-api.ts';

const origin = 'https://example.com';
const rpId = 'example.com';

Deno.test('an Effect web handler answers a registration and a sign-in', async () => {
  const store = createMemoryPasskeyStore();
  const handlers = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin: ({ username }) => Effect.succeed({ userId: 'user-1', username }),
      onRegistered: ({ userId, passkey }) =>
        Effect.sync(() => {
          store.passkeys.set(passkey.credentialId, passkey);
          return { userId };
        }),
      onAuthenticated: ({ userId }) => Effect.succeed({ userId }),
    },
    currentUserId: SampleUser.useSync((user) => user.userId),
    recheckSession: Effect.void,
  });
  // Only public endpoints are called, so the session middleware lets nothing through.
  const session = Layer.succeed(SampleSession)({
    session: () => Effect.die(new Error('No session endpoint is called')),
  });
  const web = HttpRouter.toWebHandler(
    HttpApiBuilder.layer(SampleApi).pipe(
      Layer.provide(handlers),
      Layer.provide([
        session,
        PasskeyConfig.layer({ rpId, rpName: 'Example', expectedOrigin: origin }),
        PasskeyChallenges.memory(),
        PasskeyUnitOfWork.none,
        store.layer,
      ]),
      Layer.provide(HttpServer.layerServices),
    ),
    { routerConfig: passkeyRouterConfig, disableLogger: true },
  );
  const send = (path: string, body?: unknown): Promise<Response> =>
    web.handler(
      new Request(new URL(path, origin), {
        method: 'POST',
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      }),
    );
  const authenticator = createSoftAuthenticator({ origin, rpId });

  try {
    const signUp = await (await send('/v1/auth/register/options', { username: 'ada' })).json();
    const { response, credential } = await authenticator.register(signUp.options);
    const registered = await send('/v1/auth/register', {
      newsletter: true,
      challengeId: signUp.challengeId,
      response,
    });
    assert.strictEqual(registered.status, 200);
    assert.deepStrictEqual(await registered.json(), { userId: 'user-1' });

    const signIn = await (await send('/v1/auth/authenticate/options')).json();
    const signedIn = await send('/v1/auth/authenticate', {
      challengeId: signIn.challengeId,
      response: await authenticator.authenticate(signIn.options, credential),
    });
    assert.strictEqual(signedIn.status, 200);
    assert.deepStrictEqual(await signedIn.json(), { userId: 'user-1' });
    assert.strictEqual(store.passkeys.get(credential.id)?.counter, 1);
  } finally {
    await web.dispose();
  }
});
