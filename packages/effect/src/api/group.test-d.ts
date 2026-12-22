import type { SoftAuthenticator } from '@ionaru/passkeys/testing';
import { type Effect, Schema } from 'effect';
import type { HttpApiClient, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api';
import { expectTypeOf, test } from 'vitest';

import type { createPasskey, usePasskey } from '../client/mod.ts';
import { SampleGone, SampleSession } from '../test-support/sample-api.ts';
import type { SampleApi, SamplePasskeys } from '../test-support/sample-api.ts';
import { makePasskeyGroup } from './group.ts';
import type {
  AuthenticationChallenge,
  AuthenticationResponse,
  RegistrationChallenge,
  RegistrationResponse,
} from './mod.ts';

type Endpoints = HttpApiGroup.Endpoints<typeof SamplePasskeys>;

type PayloadOf<Identifier extends string> = HttpApiEndpoint.Payload<
  HttpApiEndpoint.WithIdentifier<Endpoints, Identifier>
>['Type'];

type CreatedResponse = Extract<
  Awaited<ReturnType<typeof createPasskey>>,
  { readonly _tag: 'Ok' }
>['response'];

type UsedResponse = Extract<
  Awaited<ReturnType<typeof usePasskey>>,
  { readonly _tag: 'Ok' }
>['response'];

test('the register payload has the challengeId, the registration response and the host field', () => {
  expectTypeOf<PayloadOf<'register'>['challengeId']>().toEqualTypeOf<string>();
  expectTypeOf<PayloadOf<'register'>['response']>().toEqualTypeOf<RegistrationResponse>();
  expectTypeOf<PayloadOf<'register'>['newsletter']>().toEqualTypeOf<boolean>();
});

test('the registerOptions payload is the host fields', () => {
  expectTypeOf<PayloadOf<'registerOptions'>>().toEqualTypeOf<{ readonly username: string }>();
});

test('authenticate succeeds with the host success type', () => {
  type Client = HttpApiClient.ForApi<typeof SampleApi>;
  const authenticate = (client: Client, payload: PayloadOf<'authenticate'>) =>
    client.passkeys.authenticate({ payload });

  expectTypeOf<Effect.Success<ReturnType<typeof authenticate>>>().toEqualTypeOf<{
    readonly userId: string;
  }>();
});

test('the group has exactly the eight endpoint names', () => {
  expectTypeOf<HttpApiEndpoint.Identifier<Endpoints>>().toEqualTypeOf<
    | 'registerOptions'
    | 'register'
    | 'authenticateOptions'
    | 'authenticate'
    | 'addOptions'
    | 'add'
    | 'list'
    | 'remove'
  >();
});

test('createPasskey accepts registration options and its response fits the register payload', () => {
  expectTypeOf<RegistrationChallenge['options']>().not.toBeAny();
  expectTypeOf<RegistrationChallenge['options']>().toExtend<Parameters<typeof createPasskey>[0]>();
  expectTypeOf<CreatedResponse>().not.toBeNever();
  expectTypeOf<CreatedResponse>().toExtend<PayloadOf<'register'>['response']>();
  expectTypeOf<CreatedResponse>().toExtend<PayloadOf<'add'>['response']>();
});

test('usePasskey accepts authentication options and its response fits the authenticate payload', () => {
  expectTypeOf<AuthenticationChallenge['options']>().not.toBeAny();
  expectTypeOf<AuthenticationChallenge['options']>().toExtend<Parameters<typeof usePasskey>[0]>();
  expectTypeOf<UsedResponse>().not.toBeNever();
  expectTypeOf<UsedResponse>().toExtend<PayloadOf<'authenticate'>['response']>();
});

test('the output of the software authenticator is assignable to the response types', () => {
  expectTypeOf<
    Awaited<ReturnType<SoftAuthenticator['register']>>['response']
  >().toExtend<RegistrationResponse>();
  expectTypeOf<
    Awaited<ReturnType<SoftAuthenticator['authenticate']>>
  >().toExtend<AuthenticationResponse>();
});

test('an option that is there only sometimes keeps its fields and errors in the types', () => {
  const sometimes = {} as {
    readonly registerBegin?: { readonly username: Schema.String };
    readonly registerFinishErrors?: readonly [typeof SampleGone];
  };
  const group = makePasskeyGroup('passkeys', SampleSession, {
    registerFinishSuccess: Schema.Void,
    authenticateFinishSuccess: Schema.Void,
    ...sometimes,
  });
  type Endpoint<Identifier extends string> = HttpApiEndpoint.WithIdentifier<
    HttpApiGroup.Endpoints<typeof group>,
    Identifier
  >;

  expectTypeOf<HttpApiEndpoint.Payload<Endpoint<'registerOptions'>>['Type']>().toEqualTypeOf<{
    readonly username: string;
  }>();
  expectTypeOf<SampleGone>().toExtend<HttpApiEndpoint.Error<Endpoint<'register'>>['Type']>();
});

// oxlint-disable-next-line vitest/expect-expect -- the @ts-expect-error line is the assertion
test('a misspelled option does not compile', () => {
  makePasskeyGroup('passkeys', SampleSession, {
    registerFinishSuccess: Schema.Void,
    authenticateFinishSuccess: Schema.Void,
    // @ts-expect-error the option is called registerBeginErrors
    registerBeginError: [],
  });
});
