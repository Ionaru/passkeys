import type {
  RequestEventCommon,
  RequestHandler,
} from '@qwik.dev/router/middleware/request-handler';
import { expectTypeOf, test } from 'vitest';

import type * as client from '@ionaru/qwik-passkeys/client';
import { passkeyAuth } from '@ionaru/qwik-passkeys/server';
import type * as server from '@ionaru/qwik-passkeys/server';
import type { ChallengeStore, PasskeyConfig, PasskeyStore } from '@ionaru/qwik-passkeys/server';
import type * as coreClient from '@ionaru/passkeys/client';
import type * as core from '@ionaru/passkeys/server';

declare const store: PasskeyStore;
declare const challenges: ChallengeStore;
declare const config: PasskeyConfig;

test('the context of every hook is the event of the request', () => {
  passkeyAuth({
    rpId: 'example.com',
    rpName: 'Example',
    expectedOrigin: 'https://example.com',
    store,
    challenges,
    getSessionUserId: (event) => {
      expectTypeOf(event).toEqualTypeOf<RequestEventCommon>();
      return null;
    },
    validateUsername: (_username, event) => {
      expectTypeOf(event).toEqualTypeOf<RequestEventCommon>();
      return null;
    },
    onRegistered: (_verified, event) => {
      expectTypeOf(event).toEqualTypeOf<RequestEventCommon>();
      return new Response();
    },
    onAuthenticated: (_userId, event) => {
      expectTypeOf(event).toEqualTypeOf<RequestEventCommon>();
      return new Response();
    },
  });
});

test('the result is a request handler of Qwik Router', () => {
  expectTypeOf(passkeyAuth(config)).toExtend<RequestHandler>();
});

test('challenges is required', () => {
  const { challenges: _challenges, ...incomplete } = config;

  expectTypeOf(incomplete).not.toExtend<PasskeyConfig>();
  // @ts-expect-error: challenges is missing
  passkeyAuth(incomplete);
});

test('expectedOrigin is required', () => {
  const { expectedOrigin: _expectedOrigin, ...incomplete } = config;

  expectTypeOf(incomplete).not.toExtend<PasskeyConfig>();
  // @ts-expect-error: expectedOrigin is missing
  passkeyAuth(incomplete);
});

test('rethrow is not accepted', () => {
  expectTypeOf<PasskeyConfig>().not.toHaveProperty('rethrow');

  passkeyAuth({
    ...config,
    // @ts-expect-error: the adapter decides what reaches Qwik Router
    rethrow: () => true,
  });
});

test('the store ports are those of core', () => {
  expectTypeOf<PasskeyStore>().toEqualTypeOf<core.PasskeyStore>();
  expectTypeOf<server.StoredPasskey>().toEqualTypeOf<core.StoredPasskey>();
  expectTypeOf<server.NewPasskey>().toEqualTypeOf<core.NewPasskey>();
  expectTypeOf<server.CreatePasskeyResult>().toEqualTypeOf<core.CreatePasskeyResult>();
  expectTypeOf<server.VerifiedCredential>().toEqualTypeOf<core.VerifiedCredential>();
  expectTypeOf<server.MaybePromise<string>>().toEqualTypeOf<core.MaybePromise<string>>();

  expectTypeOf<ChallengeStore>().toEqualTypeOf<core.ChallengeStore>();
  expectTypeOf<server.ChallengeEntry>().toEqualTypeOf<core.ChallengeEntry>();
  expectTypeOf<server.IssuedChallenge>().toEqualTypeOf<core.IssuedChallenge>();
  expectTypeOf<server.RegisterChallengeEntry>().toEqualTypeOf<core.RegisterChallengeEntry>();
  expectTypeOf<server.AddChallengeEntry>().toEqualTypeOf<core.AddChallengeEntry>();
  expectTypeOf<server.AuthenticateChallengeEntry>().toEqualTypeOf<core.AuthenticateChallengeEntry>();
});

test('what the hooks receive can be named', () => {
  expectTypeOf<server.VerifiedRegistration>().toEqualTypeOf<core.VerifiedRegistration>();
  expectTypeOf<server.AuthenticationResult>().toEqualTypeOf<core.AuthenticationResult>();
});

test('the client types are those of core', () => {
  expectTypeOf<client.PasskeyClient>().toEqualTypeOf<coreClient.PasskeyClient>();
  expectTypeOf<client.PasskeyClientConfig>().toEqualTypeOf<coreClient.PasskeyClientConfig>();
  expectTypeOf<client.PasskeyEndpointConfig>().toEqualTypeOf<coreClient.PasskeyEndpointConfig>();
  expectTypeOf<client.PasskeyPaths>().toEqualTypeOf<coreClient.PasskeyPaths>();
  expectTypeOf<client.WebAuthnErrorCode>().toEqualTypeOf<coreClient.WebAuthnErrorCode>();
});
