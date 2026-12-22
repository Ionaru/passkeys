import { assert, it } from '@effect/vitest';
import { Effect } from 'effect';
import { FetchHttpClient } from 'effect/http';
import { HttpApiClient } from 'effect/http-api';
import { describe, expect } from 'vitest';

import { PasskeyChallengeInvalid } from '../api/errors.ts';
import { SampleApi } from '../test-support/sample-api.ts';
import {
  accountCookie,
  addPasskey,
  registerAccount,
  requestOptions,
  sampleOrigin,
  type WebApp,
  withWebApp,
} from '../test-support/web-app.ts';
import { passkeyRouterConfig } from './handlers.ts';

/** A valid request to an endpoint with a payload, not sent yet. */
interface PreparedRequest {
  readonly path: string;
  readonly cookie?: string;
  readonly payload: unknown;
  readonly successStatus: number;
}

const payloadEndpoints: ReadonlyArray<{
  readonly path: string;
  readonly prepare: (app: WebApp) => Promise<PreparedRequest>;
}> = [
  {
    path: '/v1/auth/register/options',
    prepare: async () => ({
      path: '/v1/auth/register/options',
      payload: { username: 'ada' },
      successStatus: 200,
    }),
  },
  {
    path: '/v1/auth/register',
    prepare: async (app) => {
      const issued = await requestOptions(app, '/v1/auth/register/options');
      const { response } = await app.authenticator.register(issued.options);
      return {
        path: '/v1/auth/register',
        payload: { newsletter: true, challengeId: issued.challengeId, response },
        successStatus: 200,
      };
    },
  },
  {
    path: '/v1/auth/authenticate',
    prepare: async (app) => {
      const credential = await registerAccount(app);
      const issued = await requestOptions(app, '/v1/auth/authenticate/options');
      const response = await app.authenticator.authenticate(issued.options, credential);
      return {
        path: '/v1/auth/authenticate',
        payload: { challengeId: issued.challengeId, response },
        successStatus: 200,
      };
    },
  },
  {
    path: '/v1/auth/passkeys',
    prepare: async (app) => {
      await registerAccount(app);
      const issued = await requestOptions(app, '/v1/auth/passkeys/options');
      const { response } = await app.authenticator.register(issued.options);
      return {
        path: '/v1/auth/passkeys',
        cookie: accountCookie,
        payload: { challengeId: issued.challengeId, response },
        successStatus: 201,
      };
    },
  },
];

const cookieOf = (prepared: PreparedRequest): { readonly cookie?: string } =>
  prepared.cookie === undefined ? {} : { cookie: prepared.cookie };

/** `undefined` sends no `Content-Type` at all. */
const refusedContentTypes = [
  { description: 'no Content-Type', contentType: undefined },
  { description: 'text/plain', contentType: 'text/plain' },
  {
    description: 'application/x-www-form-urlencoded',
    contentType: 'application/x-www-form-urlencoded',
  },
  { description: 'text/plain; application/json', contentType: 'text/plain; application/json' },
];

describe('long credential IDs', () => {
  it('adds and removes a passkey with a credential ID of 128 bytes', async () => {
    await withWebApp({}, async (app) => {
      const first = await registerAccount(app);

      const { reply, credential } = await addPasskey(app, { credentialIdLength: 128 });
      // 128 bytes are 171 characters of base64url.
      expect(credential.id).toHaveLength(171);
      expect(reply.status).toBe(201);
      expect(reply.body).toMatchObject({ credentialId: credential.id });

      const removed = await app.send('DELETE', `/v1/auth/passkeys/${credential.id}`, {
        cookie: accountCookie,
      });

      expect(removed.status).toBe(204);
      expect([...app.store.passkeys.keys()]).toEqual([first.id]);
    });
  });

  it('routes DELETE of an unknown ID of 1366 characters to the handler', async () => {
    await withWebApp({}, async (app) => {
      const reply = await app.send('DELETE', `/v1/auth/passkeys/${'A'.repeat(1366)}`, {
        cookie: accountCookie,
      });

      expect(reply.status).toBe(404);
      expect(reply.body).toEqual({ _tag: 'PasskeyUnknownCredential' });
    });
  });

  it('passkeyRouterConfig allows path parameters of 1366 characters', () => {
    expect(passkeyRouterConfig).toEqual({ maxParamLength: 1366 });
  });
});

describe.each(payloadEndpoints)('the Content-Type of POST $path', ({ prepare }) => {
  it.each(refusedContentTypes)(
    'answers 415 for $description, runs nothing and keeps the challenge',
    async ({ contentType }) => {
      await withWebApp({}, async (app) => {
        const prepared = await prepare(app);
        const text = JSON.stringify(prepared.payload);
        const hookCallsBefore = [...app.hookCalls];
        const storeCallsBefore = [...app.store.calls];
        const passkeysBefore = [...app.store.passkeys.values()];

        const headers = new Headers();
        if (prepared.cookie !== undefined) {
          headers.set('cookie', prepared.cookie);
        }
        if (contentType !== undefined) {
          headers.set('content-type', contentType);
        }
        // A Blob without a type gives a request without the header. A string would add `text/plain`.
        const request = new Request(new URL(prepared.path, sampleOrigin), {
          method: 'POST',
          headers,
          body: new Blob([text]),
        });
        expect(request.headers.get('content-type')).toBe(contentType ?? null);

        const { status } = await app.handler(request);

        expect(status).toBe(415);
        expect(app.hookCalls).toEqual(hookCallsBefore);
        expect(app.store.calls).toEqual(storeCallsBefore);
        expect([...app.store.passkeys.values()]).toEqual(passkeysBefore);

        const accepted = await app.send('POST', prepared.path, {
          ...cookieOf(prepared),
          payload: prepared.payload,
        });
        expect(accepted.status).toBe(prepared.successStatus);
      });
    },
  );

  it('accepts application/json with a charset', async () => {
    await withWebApp({}, async (app) => {
      const prepared = await prepare(app);

      const reply = await app.send('POST', prepared.path, {
        ...cookieOf(prepared),
        payload: prepared.payload,
        contentType: 'application/json; charset=utf-8',
      });

      expect(reply.status).toBe(prepared.successStatus);
    });
  });
});

describe('a defect', () => {
  it('in a hook answers 500 without its message', async () => {
    const defect = Effect.die(new Error('secret-detail-of-the-hook'));

    await withWebApp({ onRegisterBegin: defect }, async (app) => {
      const reply = await app.send('POST', '/v1/auth/register/options', {
        payload: { username: 'ada' },
      });

      expect(reply.status).toBe(500);
      expect(JSON.stringify(reply.body)).not.toContain('secret-detail-of-the-hook');
      expect(app.hookCalls.map((call) => call.hook)).toEqual(['onRegisterBegin']);
    });
  });

  it('in the store answers 500 without its message', async () => {
    const listPasskeys = () => Effect.die(new Error('secret-detail-of-the-store'));

    await withWebApp({ storeOverrides: { listPasskeys } }, async (app) => {
      const reply = await app.send('GET', '/v1/auth/passkeys', { cookie: accountCookie });

      expect(reply.status).toBe(500);
      expect(JSON.stringify(reply.body)).not.toContain('secret-detail-of-the-store');
    });
  });
});

/** The generated client of the sample API, with a `fetch` that calls the handler. */
const withClient = <Success, Failure>(
  app: WebApp,
  use: (client: HttpApiClient.ForApi<typeof SampleApi>) => Effect.Effect<Success, Failure>,
): Effect.Effect<Success, Failure> =>
  HttpApiClient.make(SampleApi, { baseUrl: sampleOrigin }).pipe(
    Effect.flatMap(use),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, (input, requestInit) =>
      app.handler(new Request(input, requestInit)),
    ),
  );

/** `withWebApp` as an Effect. */
const withWebAppEffect = <Failure>(
  use: (app: WebApp) => Effect.Effect<void, Failure>,
): Effect.Effect<void> =>
  Effect.promise(() => withWebApp({}, (app) => Effect.runPromise(use(app))));

describe('the generated HttpApiClient', () => {
  it.effect('registers an account and signs it in, with the keys a browser leaves undefined', () =>
    withWebAppEffect((app) =>
      withClient(app, (client) =>
        Effect.gen(function* () {
          const signUp = yield* client.passkeys.registerOptions({ payload: { username: 'ada' } });
          const created = yield* Effect.promise(() => app.authenticator.register(signUp.options));
          const account = yield* client.passkeys.register({
            payload: {
              newsletter: true,
              challengeId: signUp.challengeId,
              response: {
                ...created.response,
                response: { ...created.response.response, transports: undefined },
              },
            },
          });
          assert.deepStrictEqual(account, { userId: 'user-1' });

          const signIn = yield* client.passkeys.authenticateOptions();
          const response = yield* Effect.promise(() =>
            app.authenticator.authenticate(signIn.options, created.credential),
          );
          const signedIn = yield* client.passkeys.authenticate({
            payload: {
              challengeId: signIn.challengeId,
              response: { ...response, response: { ...response.response, userHandle: undefined } },
            },
          });
          assert.deepStrictEqual(signedIn, { userId: 'user-1' });
        }),
      ),
    ),
  );

  it.effect('gives a failed request back as the typed error', () =>
    withWebAppEffect((app) =>
      withClient(app, (client) =>
        Effect.gen(function* () {
          const credential = yield* Effect.promise(() => registerAccount(app));
          const signIn = yield* client.passkeys.authenticateOptions();
          const response = yield* Effect.promise(() =>
            app.authenticator.authenticate(signIn.options, credential),
          );
          const payload = { challengeId: signIn.challengeId, response };
          yield* client.passkeys.authenticate({ payload });

          const error = yield* Effect.flip(client.passkeys.authenticate({ payload }));

          assert.instanceOf(error, PasskeyChallengeInvalid);
        }),
      ),
    ),
  );
});
