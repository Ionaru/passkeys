import { Context, Effect, type Layer, Schema, SchemaGetter } from 'effect';
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiMiddleware } from 'effect/http-api';
import { expectTypeOf, test } from 'vitest';

import { PasskeyAlreadyRegistered } from '../api/errors.ts';
import { makePasskeyGroup } from '../api/group.ts';
import {
  SampleApi,
  SampleGone,
  SamplePasskeys,
  SampleSession,
  SampleUser,
} from '../test-support/sample-api.ts';
import { PasskeyChallenges } from './challenges.ts';
import { PasskeyConfig } from './config.ts';
import { makePasskeyHandlers } from './handlers.ts';
import { PasskeyStore } from './store.ts';
import { PasskeyUnitOfWork } from './unit-of-work.ts';

class HostService extends Context.Service<HostService, { readonly value: string }>()(
  'test/HostService',
) {}

type Base = PasskeyConfig | PasskeyStore | PasskeyChallenges | PasskeyUnitOfWork | SampleSession;

const currentUserId = SampleUser.useSync((user) => user.userId);

const onRegisterBegin = () => Effect.succeed({ userId: 'user-1', username: 'ada' });

const onRegistered = () => Effect.succeed({ userId: 'user-1' });

const onAuthenticated = () => Effect.succeed({ userId: 'user-1' });

const recheckSession = Effect.void;

test('hooks without services leave only the four library services and the middleware', () => {
  const layer = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: { onRegisterBegin, onRegistered, onAuthenticated },
    currentUserId,
    recheckSession,
  });

  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<Base>();
});

test('a service of onRegisterBegin is added to the requirements', () => {
  const layer = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin: () => HostService.useSync(() => ({ userId: 'user-1', username: 'ada' })),
      onRegistered,
      onAuthenticated,
    },
    currentUserId,
    recheckSession,
  });

  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<Base | HostService>();
});

test('a service of onRegistered is added to the requirements', () => {
  const layer = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin,
      onRegistered: () => HostService.useSync(() => ({ userId: 'user-1' })),
      onAuthenticated,
    },
    currentUserId,
    recheckSession,
  });

  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<Base | HostService>();
});

test('a service of onAuthenticated is added to the requirements', () => {
  const layer = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin,
      onRegistered,
      onAuthenticated: () => HostService.useSync(() => ({ userId: 'user-1' })),
    },
    currentUserId,
    recheckSession,
  });

  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<Base | HostService>();
});

test('what the middleware provides stays required for the hooks of the public endpoints', () => {
  const registerBegin = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin: () =>
        SampleUser.useSync((user) => ({ userId: user.userId, username: 'ada' })),
      onRegistered,
      onAuthenticated,
    },
    currentUserId,
    recheckSession,
  });
  const registered = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin,
      onRegistered: () => SampleUser.useSync((user) => ({ userId: user.userId })),
      onAuthenticated,
    },
    currentUserId,
    recheckSession,
  });
  const authenticated = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin,
      onRegistered,
      onAuthenticated: () => SampleUser.useSync((user) => ({ userId: user.userId })),
    },
    currentUserId,
    recheckSession,
  });

  expectTypeOf<Layer.Services<typeof registerBegin>>().toEqualTypeOf<Base | SampleUser>();
  expectTypeOf<Layer.Services<typeof registered>>().toEqualTypeOf<Base | SampleUser>();
  expectTypeOf<Layer.Services<typeof authenticated>>().toEqualTypeOf<Base | SampleUser>();
});

test('what the middleware provides is excluded for onRemoved, other services are added', () => {
  const layer = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin,
      onRegistered,
      onAuthenticated,
      onRemoved: () =>
        Effect.gen(function* () {
          yield* SampleUser;
          yield* HostService;
        }),
    },
    currentUserId,
    recheckSession,
  });

  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<Base | HostService>();
});

test('what the middleware provides is excluded for recheckSession, other services are added', () => {
  const layer = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: { onRegisterBegin, onRegistered, onAuthenticated },
    currentUserId,
    recheckSession: Effect.gen(function* () {
      yield* SampleUser;
      yield* HostService;
      return yield* Effect.fail(new HttpApiError.Unauthorized({}));
    }),
  });

  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<Base | HostService>();
});

test('hooks may fail with the errors their endpoint declares', () => {
  const layer = makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin: () => Effect.fail(new SampleGone({})),
      onRegistered: () => Effect.fail(new PasskeyAlreadyRegistered({})),
      onAuthenticated,
    },
    currentUserId,
    recheckSession,
  });

  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<Base>();
});

// oxlint-disable-next-line vitest/expect-expect -- the @ts-expect-error lines are the assertions
test('a hook with a wrong success type does not compile', () => {
  makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      // @ts-expect-error a new account has a username
      onRegisterBegin: () => Effect.succeed({ userId: 'user-1' }),
      onRegistered,
      onAuthenticated,
    },
    currentUserId,
    recheckSession,
  });

  makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin,
      // @ts-expect-error the register success type is { userId: string }
      onRegistered: () => Effect.succeed({ userId: 1 }),
      onAuthenticated,
    },
    currentUserId,
    recheckSession,
  });

  makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin,
      onRegistered,
      // @ts-expect-error the authenticate success type is { userId: string }
      onAuthenticated: () => Effect.succeed({ userId: 1 }),
    },
    currentUserId,
    recheckSession,
  });
});

// oxlint-disable-next-line vitest/expect-expect -- the @ts-expect-error lines are the assertions
test('a hook with an undeclared error does not compile', () => {
  makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      // @ts-expect-error Error is not a declared registerOptions error
      onRegisterBegin: () => Effect.fail(new Error('undeclared')),
      onRegistered,
      onAuthenticated,
    },
    currentUserId,
    recheckSession,
  });

  makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin,
      // @ts-expect-error SampleGone is not a declared register error
      onRegistered: () => Effect.fail(new SampleGone({})),
      onAuthenticated,
    },
    currentUserId,
    recheckSession,
  });

  makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin,
      onRegistered,
      // @ts-expect-error SampleGone is not a declared authenticate error
      onAuthenticated: () => Effect.fail(new SampleGone({})),
    },
    currentUserId,
    recheckSession,
  });
});

// oxlint-disable-next-line vitest/expect-expect -- the @ts-expect-error line is the assertion
test('a recheckSession with another error than the middleware does not compile', () => {
  makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: { onRegisterBegin, onRegistered, onAuthenticated },
    currentUserId,
    // @ts-expect-error recheckSession may fail only with the session middleware's error
    recheckSession: Effect.fail(new SampleGone({})),
  });
});

// oxlint-disable-next-line vitest/expect-expect -- the @ts-expect-error line is the assertion
test('recheckSession is required', () => {
  // @ts-expect-error a host must pass recheckSession, Effect.void when it has nothing to re-check
  makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: { onRegisterBegin, onRegistered, onAuthenticated },
    currentUserId,
  });
});

test('a service that a schema of the host needs is added to the requirements', () => {
  const Normalised = Schema.String.pipe(
    Schema.decode({
      decode: SchemaGetter.transformEffect((text: string) =>
        HostService.useSync((service) => service.value + text),
      ),
      encode: SchemaGetter.passthrough(),
    }),
  );
  const group = makePasskeyGroup('passkeys', SampleSession, {
    registerBegin: { username: Normalised },
    registerFinishSuccess: Schema.Void,
    authenticateFinishSuccess: Schema.Void,
  });
  const api = HttpApi.make('api').add(group);

  const layer = makePasskeyHandlers(api, group, {
    hooks: { onRegisterBegin, onRegistered: () => Effect.void, onAuthenticated: () => Effect.void },
    currentUserId,
    recheckSession,
  });

  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<Base | HostService>();
});

class RequestInformation extends Context.Service<RequestInformation, { readonly id: string }>()(
  'test/RequestInformation',
) {}

class ProvideInformation extends HttpApiMiddleware.Service<
  ProvideInformation,
  { provides: RequestInformation }
>()('test/ProvideInformation') {}

test('what a middleware of the whole group provides is excluded for the public hooks too', () => {
  const group = SamplePasskeys.middleware(ProvideInformation);
  const api = HttpApi.make('api').add(group);

  const layer = makePasskeyHandlers(api, group, {
    hooks: {
      onRegisterBegin: () =>
        RequestInformation.useSync(({ id }) => ({ userId: id, username: 'ada' })),
      onRegistered: () => RequestInformation.useSync(({ id }) => ({ userId: id })),
      onAuthenticated: () => RequestInformation.useSync(({ id }) => ({ userId: id })),
    },
    currentUserId,
    recheckSession,
  });

  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<Base | ProvideInformation>();
});

class NeedsHostService extends HttpApiMiddleware.Service<
  NeedsHostService,
  { requires: HostService; provides: SampleUser }
>()('test/NeedsHostService', { error: HttpApiError.Unauthorized }) {}

test('a service that the session middleware requires is added to the requirements', () => {
  const group = makePasskeyGroup('passkeys', NeedsHostService, {
    registerFinishSuccess: Schema.Void,
    authenticateFinishSuccess: Schema.Void,
  });
  const api = HttpApi.make('api').add(group);

  const layer = makePasskeyHandlers(api, group, {
    hooks: { onRegisterBegin, onRegistered: () => Effect.void, onAuthenticated: () => Effect.void },
    currentUserId,
    recheckSession,
  });

  expectTypeOf<Layer.Services<typeof layer>>().toEqualTypeOf<
    Exclude<Base, SampleSession> | NeedsHostService | HostService
  >();
});

// oxlint-disable-next-line vitest/expect-expect -- the @ts-expect-error line is the assertion
test('a group with an endpoint of the host is refused', () => {
  const group = SamplePasskeys.add(HttpApiEndpoint.get('rename', '/rename'));
  const api = HttpApi.make('api').add(group);

  // @ts-expect-error nothing would implement `rename`
  makePasskeyHandlers(api, group, {
    hooks: { onRegisterBegin, onRegistered, onAuthenticated },
    currentUserId,
    recheckSession,
  });
});

test('the group of the API is accepted when the whole API has a prefix or middleware', () => {
  const options = {
    hooks: { onRegisterBegin, onRegistered, onAuthenticated },
    currentUserId,
    recheckSession,
  };
  const prefixed = SampleApi.prefix('/v2');
  const withMiddleware = SampleApi.middleware(ProvideInformation);

  const prefixedLayer = makePasskeyHandlers(prefixed, prefixed.groups.passkeys, options);
  const middlewareLayer = makePasskeyHandlers(
    withMiddleware,
    withMiddleware.groups.passkeys,
    options,
  );

  expectTypeOf<Layer.Services<typeof prefixedLayer>>().toEqualTypeOf<Base>();
  expectTypeOf<Layer.Services<typeof middlewareLayer>>().toEqualTypeOf<Base | ProvideInformation>();
});

// oxlint-disable-next-line vitest/expect-expect -- the @ts-expect-error line is the assertion
test('a misspelled hook does not compile', () => {
  makePasskeyHandlers(SampleApi, SamplePasskeys, {
    hooks: {
      onRegisterBegin,
      onRegistered,
      onAuthenticated,
      // @ts-expect-error the hook is called onRemoved
      onRemovd: () => Effect.void,
    },
    currentUserId,
    recheckSession,
  });
});
