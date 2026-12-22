import { Effect, type Layer, Schema } from 'effect';
import {
  HttpEffect,
  type HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from 'effect/http';
import {
  type HttpApi,
  HttpApiBuilder,
  type HttpApiEndpoint,
  type HttpApiGroup,
  type HttpApiMiddleware,
} from 'effect/http-api';

import type { OnlyKnownKeys, PasskeyGroup } from '../api/group.ts';
import { credentialIdCharacters } from '../api/schemas.ts';
import {
  beginAddPasskey,
  beginAuthentication,
  beginRegistration,
  finishAddPasskey,
  finishAuthentication,
  finishRegistration,
  listPasskeys,
  type NewAccount,
  removePasskey,
  type RemovedPasskey,
  type VerifiedRegistration,
} from './ceremonies.ts';
import type { PasskeyChallenges } from './challenges.ts';
import type { PasskeyConfig } from './config.ts';
import type { PasskeyStore, VerifiedPasskey } from './store.ts';
import type { PasskeyUnitOfWork } from './unit-of-work.ts';

/**
 * Pass this as `routerConfig` to `HttpRouter.serve` or `HttpRouter.toWebHandler`. By default the router skips path
 * parameters of more than 100 characters, so a passkey with a long credential ID could not be removed: the client would
 * get a 404.
 */
export const passkeyRouterConfig: { readonly maxParamLength: number } = {
  maxParamLength: credentialIdCharacters,
};

type EndpointOf<Group, Identifier extends string> = HttpApiEndpoint.WithIdentifier<
  HttpApiGroup.Endpoints<Group>,
  Identifier
>;

type PayloadOf<Group, Identifier extends string> = HttpApiEndpoint.Payload<
  EndpointOf<Group, Identifier>
>['Type'];

type SuccessOf<Group, Identifier extends string> = HttpApiEndpoint.Success<
  EndpointOf<Group, Identifier>
>['Type'];

type ErrorOf<Group, Identifier extends string> = HttpApiEndpoint.Error<
  EndpointOf<Group, Identifier>
>['Type'];

/** Anything `makePasskeyGroup` returned. */
export interface PasskeyGroupLike extends HttpApiGroup.Constraint {
  readonly endpoints: HttpApiGroup.Constraint['endpoints'] &
    Readonly<Record<keyof ErasedGroup['endpoints'], HttpApiEndpoint.Constraint>>;
}

/**
 * The host's part of the endpoints. The types of payloads, answers and errors come from the group's schemas.
 *
 * For hooks in a constant of their own, write `const hooks = { ... } satisfies PasskeyHooks<typeof Passkeys>`. With
 * `const hooks: PasskeyHooks<typeof Passkeys>` the compiler forgets which services they need, and the layer requires
 * `unknown`.
 */
export interface PasskeyHooks<Group> {
  /**
   * Says who creates an account, or refuses it. Check everything here, because the client chose the payload. The username
   * must not be blank and needs a maximum length. The user ID must be new: with the ID of an existing account, anyone could add their passkey to
   * it.
   */
  readonly onRegisterBegin: (
    payload: PayloadOf<Group, 'registerOptions'>,
  ) => Effect.Effect<NewAccount, ErrorOf<Group, 'registerOptions'>, unknown>;
  /**
   * Creates the account and stores `registration.passkey`, both or neither. The credential ID must be unique over all
   * users: fail with `PasskeyAlreadyRegistered` on a duplicate, and never overwrite. Usually starts a session as well.
   */
  readonly onRegistered: (
    registration: VerifiedRegistration,
    payload: PayloadOf<Group, 'register'>,
  ) => Effect.Effect<SuccessOf<Group, 'register'>, ErrorOf<Group, 'register'>, unknown>;
  /**
   * Starts a session for the passkey's user. Runs in the unit of work that stores the new counter, so that a failure
   * undoes both.
   */
  readonly onAuthenticated: (
    passkey: VerifiedPasskey,
  ) => Effect.Effect<SuccessOf<Group, 'authenticate'>, ErrorOf<Group, 'authenticate'>, unknown>;
  /** Runs after a passkey was removed, in the same unit of work. For example to end the user's other sessions. */
  readonly onRemoved?: (removed: RemovedPasskey) => Effect.Effect<void, never, unknown>;
}

// `HttpApiBuilder.group` does not typecheck for a generic group. So the handlers are written for a group whose host
// schemas are unknown, and the layer is cast to its exact type.
type ErasedGroup = PasskeyGroup<
  string,
  HttpApiMiddleware.AnyId,
  {
    readonly registerBeginErrors: readonly [typeof Schema.Unknown];
    readonly registerFinishSuccess: typeof Schema.Unknown;
    readonly registerFinishErrors: readonly [typeof Schema.Unknown];
    readonly authenticateFinishSuccess: typeof Schema.Unknown;
    readonly authenticateFinishErrors: readonly [typeof Schema.Unknown];
  }
>;

/**
 * Refuses a body without a `Content-Type`. Effect reads one as JSON, and a page on another site can make a browser send
 * it without asking this site first. That page could then sign a visitor in to its own account. Effect itself refuses
 * every other media type than `application/json`.
 */
const withContentType = <Success, Failure, Requirements>(
  request: HttpServerRequest.HttpServerRequest,
  handle: () => Effect.Effect<Success, Failure, Requirements>,
): Effect.Effect<Success | HttpServerResponse.HttpServerResponse, Failure, Requirements> =>
  request.headers['content-type'] === undefined
    ? Effect.succeed(
        HttpServerResponse.text('Content-Type must be application/json', { status: 415 }),
      )
    : handle();

/** The answer is personal and always has the same address, so no cache may keep it. */
const withoutCaching = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(HttpServerResponse.setHeader(response, 'cache-control', 'no-store')),
);

/* oxlint-disable typescript/no-explicit-any -- erased types, cast back to the exact public ones */
const implement = (
  api: unknown,
  groupIdentifier: string,
  hooks: PasskeyHooks<ErasedGroup>,
  currentUserId: Effect.Effect<string, never, any>,
  recheckSession: Effect.Effect<void, any, any>,
) =>
  HttpApiBuilder.group(api as HttpApi.HttpApi<string, ErasedGroup>, groupIdentifier, (handlers) =>
    handlers
      .handle('registerOptions', ({ payload, request }) =>
        withContentType(request, () =>
          Effect.flatMap(hooks.onRegisterBegin(payload), beginRegistration),
        ),
      )
      .handle('register', ({ payload, request }) =>
        withContentType(request, () =>
          Effect.flatMap(finishRegistration(payload), (registration) =>
            hooks.onRegistered(registration, payload),
          ),
        ),
      )
      .handle('authenticateOptions', () => beginAuthentication())
      .handle('authenticate', ({ payload, request }) =>
        withContentType(request, () => finishAuthentication(payload, hooks.onAuthenticated)),
      )
      .handle('addOptions', () => Effect.flatMap(currentUserId, beginAddPasskey))
      .handle('add', ({ payload, request }) =>
        withContentType(request, () =>
          Effect.flatMap(currentUserId, (userId) =>
            finishAddPasskey(userId, payload, recheckSession),
          ),
        ),
      )
      .handle('list', () =>
        Effect.andThen(withoutCaching, Effect.flatMap(currentUserId, listPasskeys)),
      )
      .handle('remove', ({ params }) =>
        Effect.flatMap(currentUserId, (userId) =>
          removePasskey(userId, params.credentialId, recheckSession, hooks.onRemoved),
        ),
      ),
  );

/** Refuses a group with other endpoints: nothing would implement those. */
type OnlyPasskeyEndpoints<Group extends PasskeyGroupLike> = [
  Exclude<HttpApiGroup.Endpoints<Group>['identifier'], keyof ErasedGroup['endpoints']>,
] extends [never]
  ? unknown
  : 'Put other endpoints in a group of their own';

/** What `makePasskeyHandlers` needs from the host. */
export interface PasskeyHandlersOptions<
  Group extends PasskeyGroupLike,
  Hooks extends PasskeyHooks<Group>,
  RecheckRequirements,
> {
  readonly hooks: Hooks & OnlyKnownKeys<Hooks, PasskeyHooks<Group>>;
  /** The ID of the signed-in user, from what the session middleware provides. */
  readonly currentUserId: Effect.Effect<
    string,
    never,
    HttpApiEndpoint.MiddlewareProvides<HttpApiGroup.Endpoints<Group>> | HttpRouter.Provided
  >;
  /**
   * Checks the session once more, as the first step in the unit of work that adds or removes a passkey. The session can
   * have ended since the middleware looked at it, for example while this request waited for a lock. Fail with the
   * middleware's error to change nothing and answer as the middleware does. Pass `Effect.void` when there is nothing to
   * check: it is required so that nobody leaves it out by accident.
   */
  readonly recheckSession: Effect.Effect<
    void,
    HttpApiEndpoint.MiddlewareError<HttpApiGroup.Endpoints<Group>>,
    RecheckRequirements
  >;
}

/** The services that a hook needs. */
type HookServices<Hook> = Hook extends (
  ...input: any
) => Effect.Effect<any, any, infer Requirements>
  ? Requirements
  : never;

/* oxlint-enable typescript/no-explicit-any */

/**
 * Implements the endpoints of `makePasskeyGroup` as a layer for `HttpApiBuilder.layer`. Pass `passkeyRouterConfig` to the
 * router as well. Take the group from the API, such as `Api.groups.passkeys`: a prefix or middleware of the whole API makes it
 * another type than the group you added.
 *
 * `onRemoved` and `recheckSession` can use what the session middleware provides. The other hooks run on public endpoints,
 * where that middleware does not run. To give a hook a service per request, put an `HttpApiMiddleware` on the group.
 */
export const makePasskeyHandlers = <
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
  Group extends Groups & PasskeyGroupLike,
  Hooks extends PasskeyHooks<Group>,
  RecheckRequirements = never,
>(
  api: HttpApi.HttpApi<ApiId, Groups>,
  group: Group & OnlyPasskeyEndpoints<Group>,
  options: PasskeyHandlersOptions<Group, Hooks, RecheckRequirements>,
): Layer.Layer<
  HttpApiGroup.Service<ApiId, Group['identifier']>,
  never,
  | PasskeyConfig
  | PasskeyStore
  | PasskeyChallenges
  | PasskeyUnitOfWork
  | HttpApiEndpoint.Middleware<HttpApiGroup.Endpoints<Group>>
  | HttpApiEndpoint.MiddlewareServices<HttpApiGroup.Endpoints<Group>>
  | HttpApiEndpoint.ServerServices<HttpApiGroup.Endpoints<Group>>
  | HttpApiEndpoint.ExcludeProvided<
      EndpointOf<Group, 'registerOptions'>,
      HookServices<Hooks['onRegisterBegin']>
    >
  | HttpApiEndpoint.ExcludeProvided<
      EndpointOf<Group, 'register'>,
      HookServices<Hooks['onRegistered']>
    >
  | HttpApiEndpoint.ExcludeProvided<
      EndpointOf<Group, 'authenticate'>,
      HookServices<Hooks['onAuthenticated']>
    >
  | HttpApiEndpoint.ExcludeProvided<
      EndpointOf<Group, 'remove'>,
      HookServices<Hooks['onRemoved']> | RecheckRequirements
    >
> =>
  implement(
    api,
    group.identifier,
    options.hooks as never,
    options.currentUserId,
    options.recheckSession,
  ) as never;
