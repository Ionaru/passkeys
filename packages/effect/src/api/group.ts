import { type Context, Schema } from 'effect';
import type { HttpApiMiddleware } from 'effect/http-api';
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api';

import {
  PasskeyAlreadyRegistered,
  PasskeyChallengeInvalid,
  PasskeyLastCredential,
  PasskeyUnknownCredential,
  PasskeyVerificationFailed,
} from './errors.ts';
import {
  AuthenticationChallengeSchema,
  AuthenticationResponseSchema,
  challengeIdSchema,
  credentialIdSchema,
  PasskeyNameSchema,
  PasskeySchema,
  RegistrationChallengeSchema,
  RegistrationResponseSchema,
} from './schemas.ts';

const authenticatePayloadFields: {
  readonly challengeId: Schema.String;
  readonly response: typeof AuthenticationResponseSchema;
} = { challengeId: challengeIdSchema, response: AuthenticationResponseSchema };

const registerPayloadFields: {
  readonly challengeId: Schema.String;
  readonly response: typeof RegistrationResponseSchema;
} = { challengeId: challengeIdSchema, response: RegistrationResponseSchema };

type RegisterFailure =
  | typeof PasskeyChallengeInvalid
  | typeof PasskeyVerificationFailed
  | typeof PasskeyAlreadyRegistered;

type AuthenticateFailure =
  | typeof PasskeyChallengeInvalid
  | typeof PasskeyVerificationFailed
  | typeof PasskeyUnknownCredential;

/** What the host adds to the endpoints: a path prefix, and its own fields, answers and errors. */
export interface PasskeyGroupOptions {
  /** Put before every path, for example `/api/auth`. */
  readonly prefix?: `/${string}`;
  /** Fields of the `registerOptions` payload, such as the name of the new account. */
  readonly registerBegin?: Schema.Struct.Fields;
  /** Errors `registerOptions` can fail with. Give each one an `httpApiStatus`. */
  readonly registerBeginErrors?: ReadonlyArray<Schema.Top>;
  /** Fields added to the `register` payload. They cannot replace `challengeId` and `response`. */
  readonly registerFinish?: Schema.Struct.Fields;
  /** What `register` answers on success. */
  readonly registerFinishSuccess: Schema.Top;
  /** Errors `register` can fail with, next to the library's own. */
  readonly registerFinishErrors?: ReadonlyArray<Schema.Top>;
  /** What `authenticate` answers on success. */
  readonly authenticateFinishSuccess: Schema.Top;
  /** Errors `authenticate` can fail with, next to the library's own. */
  readonly authenticateFinishErrors?: ReadonlyArray<Schema.Top>;
}

/** The fields in an option, or none when the host leaves it out. */
type FieldsOf<Options, Key extends string> =
  Options extends Readonly<Record<Key, infer Fields extends Schema.Struct.Fields>>
    ? Fields
    : Record<never, never>;

/** The errors in an option, or none when the host leaves it out. */
type ErrorsOf<Options, Key extends string> =
  Options extends Readonly<Record<Key, infer Errors extends ReadonlyArray<Schema.Top>>>
    ? Errors[number]
    : never;

type Json<Candidate extends Schema.Constraint> = [Candidate] extends [never]
  ? never
  : Schema.toCodecJson<Candidate>;

// The endpoint types are written out, and mirror what Effect would infer. Its `error` option guards against stream
// schemas with a conditional type that cannot resolve for a generic list of host errors (TS2769), so those endpoints are
// built with `error: ... as never` and cast to these types.
type Endpoint<
  Identifier extends string,
  Method extends 'POST' | 'GET' | 'DELETE',
  Path extends string,
  Payload extends Schema.Top,
  Success extends Schema.Top,
  Failure extends Schema.Top,
  SessionId = never,
  Params extends Schema.Top = never,
> = HttpApiEndpoint.HttpApiEndpoint<
  Identifier,
  Method,
  Path,
  Params,
  never,
  Payload,
  never,
  Schema.toCodecJson<Success>,
  Json<Failure>,
  SessionId,
  HttpApiMiddleware.Requires<SessionId>
>;

type PasskeyEndpoints<SessionId, Options extends PasskeyGroupOptions> =
  | Endpoint<
      'registerOptions',
      'POST',
      '/register/options',
      Schema.toCodecJson<Schema.Struct<FieldsOf<Options, 'registerBegin'>>>,
      typeof RegistrationChallengeSchema,
      ErrorsOf<Options, 'registerBeginErrors'>
    >
  | Endpoint<
      'register',
      'POST',
      '/register',
      Schema.toCodecJson<
        Schema.Struct<FieldsOf<Options, 'registerFinish'> & typeof registerPayloadFields>
      >,
      Options['registerFinishSuccess'],
      RegisterFailure | ErrorsOf<Options, 'registerFinishErrors'>
    >
  | Endpoint<
      'authenticateOptions',
      'POST',
      '/authenticate/options',
      never,
      typeof AuthenticationChallengeSchema,
      never
    >
  | Endpoint<
      'authenticate',
      'POST',
      '/authenticate',
      Schema.toCodecJson<Schema.Struct<typeof authenticatePayloadFields>>,
      Options['authenticateFinishSuccess'],
      AuthenticateFailure | ErrorsOf<Options, 'authenticateFinishErrors'>
    >
  | Endpoint<
      'addOptions',
      'POST',
      '/passkeys/options',
      never,
      typeof RegistrationChallengeSchema,
      never,
      SessionId
    >
  | Endpoint<
      'add',
      'POST',
      '/passkeys',
      Schema.toCodecJson<
        Schema.Struct<
          typeof registerPayloadFields & {
            readonly name: Schema.optionalKey<typeof PasskeyNameSchema>;
          }
        >
      >,
      typeof PasskeySchema,
      RegisterFailure,
      SessionId
    >
  | Endpoint<
      'list',
      'GET',
      '/passkeys',
      never,
      Schema.$Array<typeof PasskeySchema>,
      never,
      SessionId
    >
  | Endpoint<
      'remove',
      'DELETE',
      '/passkeys/:credentialId',
      never,
      HttpApiSchema.NoContent,
      typeof PasskeyUnknownCredential | typeof PasskeyLastCredential,
      SessionId,
      Schema.toCodecStringTree<Schema.Struct<{ credentialId: Schema.String }>>
    >;

type PrefixedEndpoints<Endpoints, Prefix> = Prefix extends `/${string}`
  ? HttpApiEndpoint.AddPrefix<Endpoints, Prefix>
  : Endpoints;

/** What `makePasskeyGroup` returns. The library names the endpoints, the host names the group. */
export type PasskeyGroup<
  Identifier extends string,
  SessionId extends HttpApiMiddleware.AnyId,
  Options extends PasskeyGroupOptions,
> = HttpApiGroup.HttpApiGroup<
  Identifier,
  PrefixedEndpoints<PasskeyEndpoints<SessionId, Options>, Options['prefix']>
>;

/** Refuses a key that does not exist, such as a misspelled one: a type parameter accepts those. */
export type OnlyKnownKeys<Given, Known> = {
  readonly [Key in Exclude<keyof Given, keyof Known>]: never;
};

/**
 * Builds the passkey endpoints as an `HttpApiGroup`. `registerOptions`, `register`, `authenticateOptions` and
 * `authenticate` are public. `addOptions`, `add`, `list` and `remove` run behind `session`, the host's middleware that
 * requires a signed-in user.
 */
export const makePasskeyGroup = <
  const Identifier extends string,
  SessionId extends HttpApiMiddleware.AnyId,
  SessionShape,
  const Options extends PasskeyGroupOptions,
>(
  identifier: Identifier,
  session: Context.Key<SessionId, SessionShape>,
  options: Options & OnlyKnownKeys<Options, PasskeyGroupOptions>,
): PasskeyGroup<Identifier, SessionId, Options> => {
  const settings: PasskeyGroupOptions = options;
  const group = HttpApiGroup.make(identifier).add(
    HttpApiEndpoint.post('registerOptions', '/register/options', {
      payload: Schema.Struct(settings.registerBegin ?? {}),
      success: RegistrationChallengeSchema,
      error: (settings.registerBeginErrors ?? []) as never,
    }),
    HttpApiEndpoint.post('register', '/register', {
      payload: Schema.Struct({ ...settings.registerFinish, ...registerPayloadFields }),
      success: settings.registerFinishSuccess,
      error: [
        PasskeyChallengeInvalid,
        PasskeyVerificationFailed,
        PasskeyAlreadyRegistered,
        ...(settings.registerFinishErrors ?? []),
      ] as never,
    }),
    HttpApiEndpoint.post('authenticateOptions', '/authenticate/options', {
      success: AuthenticationChallengeSchema,
    }),
    HttpApiEndpoint.post('authenticate', '/authenticate', {
      payload: Schema.Struct(authenticatePayloadFields),
      success: settings.authenticateFinishSuccess,
      error: [
        PasskeyChallengeInvalid,
        PasskeyVerificationFailed,
        PasskeyUnknownCredential,
        ...(settings.authenticateFinishErrors ?? []),
      ] as never,
    }),
    HttpApiEndpoint.post('addOptions', '/passkeys/options', {
      success: RegistrationChallengeSchema,
    }).middleware(session),
    HttpApiEndpoint.post('add', '/passkeys', {
      payload: Schema.Struct({
        ...registerPayloadFields,
        name: Schema.optionalKey(PasskeyNameSchema),
      }),
      success: PasskeySchema.pipe(HttpApiSchema.status(201)),
      error: [PasskeyChallengeInvalid, PasskeyVerificationFailed, PasskeyAlreadyRegistered],
    }).middleware(session),
    HttpApiEndpoint.get('list', '/passkeys', {
      success: Schema.Array(PasskeySchema),
    }).middleware(session),
    HttpApiEndpoint.delete('remove', '/passkeys/:credentialId', {
      params: { credentialId: credentialIdSchema },
      error: [PasskeyUnknownCredential, PasskeyLastCredential],
    }).middleware(session),
  );

  return (settings.prefix === undefined ? group : group.prefix(settings.prefix)) as never;
};
