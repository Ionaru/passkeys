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

type PathPrefix = `/${string}`;

type NoErrors = readonly [];

type Json<Candidate> = [Candidate] extends [never]
  ? never
  : Candidate extends Schema.Constraint
    ? Schema.toCodecJson<Candidate>
    : never;

type JsonErrors<Errors extends ReadonlyArray<Schema.Top>> = Json<Errors[number]>;

type AuthenticatePayloadFields = {
  readonly challengeId: Schema.String;
  readonly response: typeof AuthenticationResponseSchema;
};

type RegisterPayloadFields = {
  readonly challengeId: Schema.String;
  readonly response: typeof RegistrationResponseSchema;
};

const authenticatePayloadFields: AuthenticatePayloadFields = {
  challengeId: challengeIdSchema,
  response: AuthenticationResponseSchema,
};

const registerPayloadFields: RegisterPayloadFields = {
  challengeId: challengeIdSchema,
  response: RegistrationResponseSchema,
};

// The endpoint types are written out, and mirror what Effect would infer. Its `error` option guards against stream
// schemas with a conditional type that cannot resolve for a generic list of host errors (TS2769), so those endpoints are
// built with `error: ... as never` and cast to these types.
type Endpoint<
  Identifier extends string,
  Method extends 'POST' | 'GET' | 'DELETE',
  Path extends string,
  Params extends Schema.Top,
  Payload extends Schema.Top,
  Success extends Schema.Top,
  Failure extends Schema.Top,
> = HttpApiEndpoint.HttpApiEndpoint<
  Identifier,
  Method,
  Path,
  Params,
  never,
  Payload,
  never,
  Success,
  Failure
>;

/** `POST /register/options`: starts creating an account. */
export type RegisterOptionsEndpoint<
  Fields extends Schema.Struct.Fields,
  Errors extends ReadonlyArray<Schema.Top>,
> = Endpoint<
  'registerOptions',
  'POST',
  '/register/options',
  never,
  Schema.toCodecJson<Schema.Struct<Fields>>,
  Schema.toCodecJson<typeof RegistrationChallengeSchema>,
  JsonErrors<Errors>
>;

/** `POST /register`: finishes creating an account. */
export type RegisterEndpoint<
  Fields extends Schema.Struct.Fields,
  Success extends Schema.Top,
  Errors extends ReadonlyArray<Schema.Top>,
> = Endpoint<
  'register',
  'POST',
  '/register',
  never,
  Schema.toCodecJson<Schema.Struct<Fields & RegisterPayloadFields>>,
  Schema.toCodecJson<Success>,
  Schema.toCodecJson<
    | typeof PasskeyChallengeInvalid
    | typeof PasskeyVerificationFailed
    | typeof PasskeyAlreadyRegistered
    | Errors[number]
  >
>;

/** `POST /authenticate/options`: starts a sign-in. */
export type AuthenticateOptionsEndpoint = Endpoint<
  'authenticateOptions',
  'POST',
  '/authenticate/options',
  never,
  never,
  Schema.toCodecJson<typeof AuthenticationChallengeSchema>,
  never
>;

/** `POST /authenticate`: finishes a sign-in. */
export type AuthenticateEndpoint<
  Success extends Schema.Top,
  Errors extends ReadonlyArray<Schema.Top>,
> = Endpoint<
  'authenticate',
  'POST',
  '/authenticate',
  never,
  Schema.toCodecJson<Schema.Struct<AuthenticatePayloadFields>>,
  Schema.toCodecJson<Success>,
  Schema.toCodecJson<
    | typeof PasskeyChallengeInvalid
    | typeof PasskeyVerificationFailed
    | typeof PasskeyUnknownCredential
    | Errors[number]
  >
>;

type ProtectedEndpoint<
  Identifier extends string,
  Method extends 'POST' | 'GET' | 'DELETE',
  Path extends string,
  Params extends Schema.Top,
  Payload extends Schema.Top,
  Success extends Schema.Top,
  Failure extends Schema.Top,
  SessionId extends HttpApiMiddleware.AnyId,
> = HttpApiEndpoint.HttpApiEndpoint<
  Identifier,
  Method,
  Path,
  Params,
  never,
  Payload,
  never,
  Success,
  Failure,
  SessionId,
  HttpApiMiddleware.Requires<SessionId>
>;

type ProtectedEndpoints<SessionId extends HttpApiMiddleware.AnyId> = readonly [
  ProtectedEndpoint<
    'addOptions',
    'POST',
    '/passkeys/options',
    never,
    never,
    Schema.toCodecJson<typeof RegistrationChallengeSchema>,
    never,
    SessionId
  >,
  ProtectedEndpoint<
    'add',
    'POST',
    '/passkeys',
    never,
    Schema.toCodecJson<
      Schema.Struct<{
        readonly challengeId: Schema.String;
        readonly response: typeof RegistrationResponseSchema;
        readonly name: Schema.optionalKey<typeof PasskeyNameSchema>;
      }>
    >,
    Schema.toCodecJson<typeof PasskeySchema>,
    Schema.toCodecJson<
      | typeof PasskeyChallengeInvalid
      | typeof PasskeyVerificationFailed
      | typeof PasskeyAlreadyRegistered
    >,
    SessionId
  >,
  ProtectedEndpoint<
    'list',
    'GET',
    '/passkeys',
    never,
    never,
    Schema.toCodecJson<Schema.$Array<typeof PasskeySchema>>,
    never,
    SessionId
  >,
  ProtectedEndpoint<
    'remove',
    'DELETE',
    '/passkeys/:credentialId',
    Schema.toCodecStringTree<Schema.Struct<{ credentialId: Schema.String }>>,
    never,
    Schema.toCodecJson<HttpApiSchema.NoContent>,
    Schema.toCodecJson<typeof PasskeyUnknownCredential | typeof PasskeyLastCredential>,
    SessionId
  >,
];

const protectedEndpoints = <SessionId extends HttpApiMiddleware.AnyId, SessionShape>(
  session: Context.Key<SessionId, SessionShape>,
): ProtectedEndpoints<SessionId> => {
  const addOptions = HttpApiEndpoint.post('addOptions', '/passkeys/options', {
    success: RegistrationChallengeSchema,
  }).middleware(session);

  const add = HttpApiEndpoint.post('add', '/passkeys', {
    payload: Schema.Struct({
      ...registerPayloadFields,
      name: Schema.optionalKey(PasskeyNameSchema),
    }),
    success: PasskeySchema.pipe(HttpApiSchema.status(201)),
    error: [PasskeyChallengeInvalid, PasskeyVerificationFailed, PasskeyAlreadyRegistered],
  }).middleware(session);

  const list = HttpApiEndpoint.get('list', '/passkeys', {
    success: Schema.Array(PasskeySchema),
  }).middleware(session);

  const remove = HttpApiEndpoint.delete('remove', '/passkeys/:credentialId', {
    params: { credentialId: credentialIdSchema },
    error: [PasskeyUnknownCredential, PasskeyLastCredential],
  }).middleware(session);

  return [addOptions, add, list, remove] as const;
};

type PrefixedEndpoints<Endpoints, Prefix extends PathPrefix | undefined> = Prefix extends PathPrefix
  ? HttpApiEndpoint.AddPrefix<Endpoints, Prefix>
  : Endpoints;

/** What the host adds to the endpoints: a path prefix, and its own fields, answers and errors. */
export interface PasskeyGroupOptions<
  Prefix extends PathPrefix | undefined,
  RegisterBeginFields extends Schema.Struct.Fields,
  RegisterBeginErrors extends ReadonlyArray<Schema.Top>,
  RegisterFinishFields extends Schema.Struct.Fields,
  RegisterFinishSuccess extends Schema.Top,
  RegisterFinishErrors extends ReadonlyArray<Schema.Top>,
  AuthenticateFinishSuccess extends Schema.Top,
  AuthenticateFinishErrors extends ReadonlyArray<Schema.Top>,
> {
  /** Put before every path, for example `/api/auth`. */
  readonly prefix?: Prefix;
  /** Fields of the `registerOptions` payload, such as the name of the new account. */
  readonly registerBegin?: RegisterBeginFields;
  /** Errors `registerOptions` can fail with. Give each one an `httpApiStatus`. */
  readonly registerBeginErrors?: RegisterBeginErrors;
  /** Fields added to the `register` payload. They cannot replace `challengeId` and `response`. */
  readonly registerFinish?: RegisterFinishFields;
  /** What `register` answers on success. */
  readonly registerFinishSuccess: RegisterFinishSuccess;
  /** Errors `register` can fail with, next to the library's own. */
  readonly registerFinishErrors?: RegisterFinishErrors;
  /** What `authenticate` answers on success. */
  readonly authenticateFinishSuccess: AuthenticateFinishSuccess;
  /** Errors `authenticate` can fail with, next to the library's own. */
  readonly authenticateFinishErrors?: AuthenticateFinishErrors;
}

/** What `makePasskeyGroup` returns. The library names the endpoints, the host names the group. */
export type PasskeyGroup<
  Identifier extends string,
  SessionId extends HttpApiMiddleware.AnyId,
  Prefix extends PathPrefix | undefined,
  RegisterBeginFields extends Schema.Struct.Fields,
  RegisterBeginErrors extends ReadonlyArray<Schema.Top>,
  RegisterFinishFields extends Schema.Struct.Fields,
  RegisterFinishSuccess extends Schema.Top,
  RegisterFinishErrors extends ReadonlyArray<Schema.Top>,
  AuthenticateFinishSuccess extends Schema.Top,
  AuthenticateFinishErrors extends ReadonlyArray<Schema.Top>,
> = HttpApiGroup.HttpApiGroup<
  Identifier,
  PrefixedEndpoints<
    | RegisterOptionsEndpoint<RegisterBeginFields, RegisterBeginErrors>
    | RegisterEndpoint<RegisterFinishFields, RegisterFinishSuccess, RegisterFinishErrors>
    | AuthenticateOptionsEndpoint
    | AuthenticateEndpoint<AuthenticateFinishSuccess, AuthenticateFinishErrors>
    | ProtectedEndpoints<SessionId>[number],
    Prefix
  >
>;

/**
 * Builds the passkey endpoints as an `HttpApiGroup`. `registerOptions`, `register`, `authenticateOptions` and
 * `authenticate` are public. `addOptions`, `add`, `list` and `remove` run behind `session`, the host's middleware that
 * requires a signed-in user.
 */
export const makePasskeyGroup = <
  const Identifier extends string,
  SessionId extends HttpApiMiddleware.AnyId,
  SessionShape,
  const Prefix extends PathPrefix | undefined = undefined,
  RegisterBeginFields extends Schema.Struct.Fields = Record<never, never>,
  const RegisterBeginErrors extends ReadonlyArray<Schema.Top> = NoErrors,
  RegisterFinishFields extends Schema.Struct.Fields = Record<never, never>,
  RegisterFinishSuccess extends Schema.Top = typeof Schema.Void,
  const RegisterFinishErrors extends ReadonlyArray<Schema.Top> = NoErrors,
  AuthenticateFinishSuccess extends Schema.Top = typeof Schema.Void,
  const AuthenticateFinishErrors extends ReadonlyArray<Schema.Top> = NoErrors,
>(
  identifier: Identifier,
  session: Context.Key<SessionId, SessionShape>,
  options: PasskeyGroupOptions<
    Prefix,
    RegisterBeginFields,
    RegisterBeginErrors,
    RegisterFinishFields,
    RegisterFinishSuccess,
    RegisterFinishErrors,
    AuthenticateFinishSuccess,
    AuthenticateFinishErrors
  >,
): PasskeyGroup<
  Identifier,
  SessionId,
  Prefix,
  RegisterBeginFields,
  RegisterBeginErrors,
  RegisterFinishFields,
  RegisterFinishSuccess,
  RegisterFinishErrors,
  AuthenticateFinishSuccess,
  AuthenticateFinishErrors
> => {
  const registerOptions = HttpApiEndpoint.post('registerOptions', '/register/options', {
    payload: Schema.Struct(options.registerBegin ?? {}),
    success: RegistrationChallengeSchema,
    error: (options.registerBeginErrors ?? []) as never,
  });

  const register = HttpApiEndpoint.post('register', '/register', {
    payload: Schema.Struct({ ...options.registerFinish, ...registerPayloadFields }),
    success: options.registerFinishSuccess,
    error: [
      PasskeyChallengeInvalid,
      PasskeyVerificationFailed,
      PasskeyAlreadyRegistered,
      ...(options.registerFinishErrors ?? []),
    ] as never,
  });

  const authenticateOptions = HttpApiEndpoint.post('authenticateOptions', '/authenticate/options', {
    success: AuthenticationChallengeSchema,
  });

  const authenticate = HttpApiEndpoint.post('authenticate', '/authenticate', {
    payload: Schema.Struct(authenticatePayloadFields),
    success: options.authenticateFinishSuccess,
    error: [
      PasskeyChallengeInvalid,
      PasskeyVerificationFailed,
      PasskeyUnknownCredential,
      ...(options.authenticateFinishErrors ?? []),
    ] as never,
  });

  const group = HttpApiGroup.make(identifier).add(
    registerOptions,
    register,
    authenticateOptions,
    authenticate,
    ...protectedEndpoints(session),
  );

  return (options.prefix === undefined ? group : group.prefix(options.prefix)) as never;
};
