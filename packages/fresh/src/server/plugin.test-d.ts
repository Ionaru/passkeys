import type { App } from 'fresh';
import { expectTypeOf, test } from 'vitest';

import type * as client from '@ionaru/fresh-passkeys/client';
import { passkeyAuth } from '@ionaru/fresh-passkeys/server';
import type * as server from '@ionaru/fresh-passkeys/server';
import type { ChallengeStore, PasskeyConfig, PasskeyStore } from '@ionaru/fresh-passkeys/server';
import type * as coreClient from '@ionaru/passkeys/client';
import type * as core from '@ionaru/passkeys/server';

interface State {
  userId: string | null;
}

declare const app: App<State>;
declare const store: PasskeyStore;
declare const challenges: ChallengeStore;
declare const config: PasskeyConfig<State>;

test('the State of the app is inferred in every hook', () => {
  const returned = passkeyAuth(app, {
    rpId: 'example.com',
    rpName: 'Example',
    expectedOrigin: 'https://example.com',
    store,
    challenges,
    getSessionUserId: (state) => {
      expectTypeOf(state).toEqualTypeOf<State>();
      return state.userId;
    },
    validateUsername: (_username, state) => {
      expectTypeOf(state).toEqualTypeOf<State>();
      return null;
    },
    onRegistered: (_verified, state) => {
      expectTypeOf(state).toEqualTypeOf<State>();
      return new Response();
    },
    onAuthenticated: (_userId, state) => {
      expectTypeOf(state).toEqualTypeOf<State>();
      return new Response();
    },
  });

  expectTypeOf(returned).toEqualTypeOf<App<State>>();
});

test('challenges is required', () => {
  const { challenges: _challenges, ...incomplete } = config;

  expectTypeOf(incomplete).not.toExtend<PasskeyConfig<State>>();
  // @ts-expect-error: challenges is missing
  passkeyAuth(app, incomplete);
});

test('expectedOrigin is required', () => {
  const { expectedOrigin: _expectedOrigin, ...incomplete } = config;

  expectTypeOf(incomplete).not.toExtend<PasskeyConfig<State>>();
  // @ts-expect-error: expectedOrigin is missing
  passkeyAuth(app, incomplete);
});

test('rethrow is not accepted', () => {
  expectTypeOf<PasskeyConfig<State>>().not.toHaveProperty('rethrow');

  passkeyAuth(app, {
    ...config,
    // @ts-expect-error: the adapter decides what reaches Fresh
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
