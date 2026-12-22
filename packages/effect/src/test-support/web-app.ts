// A host of the sample API behind `HttpRouter.toWebHandler`, with the ceremonies a browser would run against it.
import {
  createSoftAuthenticator,
  type SoftAuthenticateOverrides,
  type SoftAuthenticator,
  type SoftCredential,
  type SoftRegisterOverrides,
} from '@ionaru/passkeys/testing';
import { Effect, Layer, Redacted } from 'effect';
import { HttpRouter, HttpServer, type HttpServerRequest } from 'effect/http';
import { HttpApiBuilder, HttpApiError } from 'effect/http-api';
import { expect } from 'vitest';

import type { PasskeyAlreadyRegistered } from '../api/errors.ts';
import { PasskeyChallenges } from '../server/challenges.ts';
import { PasskeyConfig } from '../server/config.ts';
import { makePasskeyHandlers, passkeyRouterConfig } from '../server/handlers.ts';
import type { PasskeyStoreShape } from '../server/store.ts';
import { PasskeyUnitOfWork } from '../server/unit-of-work.ts';
import { createMemoryPasskeyStore, type MemoryPasskeyStore } from './memory-passkey-store.ts';
import {
  SampleApi,
  type SampleGone,
  SamplePasskeys,
  SampleSession,
  SampleUser,
} from './sample-api.ts';

export const sampleOrigin: string = 'https://example.com';
export const sampleRelyingPartyId: string = 'example.com';
/** The session cookie of the account that `registerAccount` creates. */
export const accountCookie: string = 'session=user-1';

/** A call of a hook or of `recheckSession`, with what it was given. */
export interface HookCall {
  readonly hook:
    | 'onRegisterBegin'
    | 'onRegistered'
    | 'onAuthenticated'
    | 'onRemoved'
    | 'recheckSession';
  readonly values: ReadonlyArray<unknown>;
}

export interface WebAppOptions {
  /** Each hook effect runs first in its hook. */
  readonly onRegisterBegin?: Effect.Effect<void, SampleGone>;
  readonly onRegistered?: Effect.Effect<
    void,
    PasskeyAlreadyRegistered,
    HttpServerRequest.HttpServerRequest
  >;
  readonly onAuthenticated?: Effect.Effect<void, never, HttpServerRequest.HttpServerRequest>;
  readonly storeOverrides?: Partial<PasskeyStoreShape>;
}

export interface SendOptions {
  readonly cookie?: string;
  /** Sent as JSON, with `Content-Type: application/json` unless `contentType` says otherwise. */
  readonly payload?: unknown;
  /** Sent as it is, when there is no `payload`. */
  readonly body?: string | Blob;
  readonly contentType?: string;
}

export interface Reply {
  readonly status: number;
  readonly headers: Headers;
  /** Parsed when the response is JSON, the text otherwise. */
  readonly body: unknown;
}

export interface WebApp {
  readonly handler: (request: Request) => Promise<Response>;
  readonly send: (method: string, path: string, options?: SendOptions) => Promise<Reply>;
  readonly store: MemoryPasskeyStore;
  readonly authenticator: SoftAuthenticator;
  readonly hookCalls: ReadonlyArray<HookCall>;
  /** Users whose session `recheckSession` refuses. */
  readonly revokedUserIds: Set<string>;
}

/** The body of the three options endpoints, as far as the software authenticator needs it. */
export interface IssuedOptions {
  readonly challengeId: string;
  readonly options: { readonly challenge: string };
}

/** Builds the app, runs `use` with it and disposes of it. The account that registers is `user-1`. */
export async function withWebApp(
  options: WebAppOptions,
  use: (app: WebApp) => Promise<void>,
): Promise<void> {
  const store = createMemoryPasskeyStore(options.storeOverrides);
  const hookCalls: HookCall[] = [];
  const revokedUserIds = new Set<string>();
  const record = (hook: HookCall['hook'], ...values: unknown[]): void => {
    hookCalls.push({ hook, values });
  };

  const handlers = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin: (payload) =>
        Effect.gen(function* () {
          record('onRegisterBegin', payload);
          yield* options.onRegisterBegin ?? Effect.void;
          return { userId: 'user-1', username: payload.username };
        }),
      onRegistered: (registration, payload) =>
        Effect.gen(function* () {
          record('onRegistered', registration, payload);
          yield* options.onRegistered ?? Effect.void;
          store.passkeys.set(registration.passkey.credentialId, registration.passkey);
          store.usernames.set(registration.userId, registration.username);
          return { userId: registration.userId };
        }),
      onAuthenticated: (passkey) =>
        Effect.gen(function* () {
          record('onAuthenticated', passkey);
          yield* options.onAuthenticated ?? Effect.void;
          return { userId: passkey.userId };
        }),
      onRemoved: (removed) => Effect.sync(() => record('onRemoved', removed)),
    },
    currentUserId: SampleUser.useSync((user) => user.userId),
    recheckSession: SampleUser.use((user) =>
      Effect.suspend(() => {
        record('recheckSession', user.userId);
        return revokedUserIds.has(user.userId)
          ? Effect.fail(new HttpApiError.Unauthorized({}))
          : Effect.void;
      }),
    ),
  });

  const session = Layer.succeed(SampleSession)({
    session: (httpEffect, { credential }) => {
      const userId = Redacted.value(credential);
      return userId === ''
        ? Effect.fail(new HttpApiError.Unauthorized({}))
        : Effect.provideService(httpEffect, SampleUser, { userId });
    },
  });

  const web = HttpRouter.toWebHandler(
    HttpApiBuilder.layer(SampleApi).pipe(
      Layer.provide(handlers),
      Layer.provide([
        session,
        PasskeyConfig.layer({
          rpId: sampleRelyingPartyId,
          rpName: 'Example',
          expectedOrigin: sampleOrigin,
        }),
        PasskeyChallenges.memory(),
        PasskeyUnitOfWork.none,
        store.layer,
      ]),
      Layer.provide(HttpServer.layerServices),
    ),
    { routerConfig: passkeyRouterConfig, disableLogger: true },
  );

  const handler = (request: Request): Promise<Response> => web.handler(request);

  const send: WebApp['send'] = async (method, path, sendOptions = {}) => {
    const headers = new Headers();
    if (sendOptions.cookie !== undefined) {
      headers.set('cookie', sendOptions.cookie);
    }
    const contentType =
      sendOptions.contentType ??
      (sendOptions.payload === undefined ? undefined : 'application/json');
    if (contentType !== undefined) {
      headers.set('content-type', contentType);
    }
    const body =
      sendOptions.payload === undefined ? sendOptions.body : JSON.stringify(sendOptions.payload);
    const response = await handler(
      new Request(new URL(path, sampleOrigin), {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
      }),
    );
    const text = await response.text();
    const isJson = response.headers.get('content-type')?.startsWith('application/json') === true;
    return {
      status: response.status,
      headers: response.headers,
      body: isJson ? (JSON.parse(text) as unknown) : text,
    };
  };

  try {
    await use({
      handler,
      send,
      store,
      authenticator: createSoftAuthenticator({
        origin: sampleOrigin,
        rpId: sampleRelyingPartyId,
      }),
      hookCalls,
      revokedUserIds,
    });
  } finally {
    await web.dispose();
  }
}

/** The options of a registration, a sign-in or an added passkey. */
export async function requestOptions(
  app: WebApp,
  path: '/v1/auth/register/options' | '/v1/auth/authenticate/options' | '/v1/auth/passkeys/options',
): Promise<IssuedOptions> {
  const reply = await app.send(
    'POST',
    path,
    path === '/v1/auth/register/options'
      ? { payload: { username: 'ada' } }
      : path === '/v1/auth/passkeys/options'
        ? { cookie: accountCookie }
        : {},
  );
  expect(reply.status).toBe(200);
  return reply.body as IssuedOptions;
}

/** Signs `user-1` up. The reply is that of `POST /register`. */
export async function finishRegistration(
  app: WebApp,
  overrides: SoftRegisterOverrides = {},
): Promise<{ readonly reply: Reply; readonly credential: SoftCredential }> {
  const issued = await requestOptions(app, '/v1/auth/register/options');
  const { response, credential } = await app.authenticator.register(issued.options, overrides);
  const reply = await app.send('POST', '/v1/auth/register', {
    payload: { newsletter: true, challengeId: issued.challengeId, response },
  });
  return { reply, credential };
}

/** Creates the account `user-1` with its first passkey. */
export async function registerAccount(
  app: WebApp,
  overrides: SoftRegisterOverrides = {},
): Promise<SoftCredential> {
  const { reply, credential } = await finishRegistration(app, overrides);
  expect(reply.status).toBe(200);
  return credential;
}

/** Signs in. The reply is that of `POST /authenticate`, and `payload` is what was sent to it. */
export async function signIn(
  app: WebApp,
  credential: SoftCredential,
  overrides: SoftAuthenticateOverrides = {},
): Promise<{ readonly reply: Reply; readonly payload: unknown }> {
  const issued = await requestOptions(app, '/v1/auth/authenticate/options');
  const response = await app.authenticator.authenticate(issued.options, credential, overrides);
  const payload = { challengeId: issued.challengeId, response };
  return { reply: await app.send('POST', '/v1/auth/authenticate', { payload }), payload };
}

/** Adds a passkey to the account of `registerAccount`. The reply is that of `POST /passkeys`. */
export async function addPasskey(
  app: WebApp,
  overrides: SoftRegisterOverrides = {},
): Promise<{ readonly reply: Reply; readonly credential: SoftCredential }> {
  const issued = await requestOptions(app, '/v1/auth/passkeys/options');
  const { response, credential } = await app.authenticator.register(issued.options, overrides);
  const reply = await app.send('POST', '/v1/auth/passkeys', {
    cookie: accountCookie,
    payload: { challengeId: issued.challengeId, response, name: 'Laptop' },
  });
  return { reply, credential };
}
