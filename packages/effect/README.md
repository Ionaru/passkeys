# @ionaru/effect-passkeys

Passkey (WebAuthn) sign-up and sign-in for [Effect](https://effect.website) servers. You get the endpoints as an
`HttpApiGroup`, and the ceremonies as Effects for a server without `HttpApi`.

The library creates challenges, verifies what the browser sends back and keeps signature counters. Your application keeps
its own users, sessions and database, and decides what the endpoints answer. There is no UI in it. The WebAuthn part is
[`@ionaru/passkeys`](https://jsr.io/@ionaru/passkeys).

## Install

```sh
deno add jsr:@ionaru/effect-passkeys npm:effect
npm install effect && npx jsr add @ionaru/effect-passkeys
pnpm add effect jsr:@ionaru/effect-passkeys
```

It works with Effect 4, and is tested with 4.0.0, 4.1.2 and 4.2.1. Effect calls its HTTP modules unstable, so a newer minor
version can change them. With another major version your package manager installs a second copy of Effect, and the two do
not work together.

## Entry points

There is no default entry point, so that server code never ends up in a browser bundle.

| Import                           | Use it in | What it has                                                        |
| -------------------------------- | --------- | ------------------------------------------------------------------ |
| `@ionaru/effect-passkeys/api`    | both      | `makePasskeyGroup`, the schemas and the errors                     |
| `@ionaru/effect-passkeys/server` | servers   | `makePasskeyHandlers`, the ceremonies and the services you provide |
| `@ionaru/effect-passkeys/client` | browsers  | The browser's side of a ceremony. Loads no Effect code             |

## The API

`makePasskeyGroup` builds the endpoints. You choose the name of the group, a path prefix, your own fields, answers and
errors, and the middleware that requires a signed-in user. An example for a site where usernames are unique:

```ts
// api.ts
import { makePasskeyGroup } from '@ionaru/effect-passkeys/api';
import { Context, Schema } from 'effect';
import { HttpApi, HttpApiError, HttpApiMiddleware, HttpApiSecurity } from 'effect/http-api';

export class CurrentSession extends Context.Service<
  CurrentSession,
  { readonly sessionId: string; readonly userId: string }
>()('CurrentSession') {}

export const sessionCookie = HttpApiSecurity.apiKey({ key: 'session', in: 'cookie' });

export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentSession }
>()('Authentication', {
  error: HttpApiError.Unauthorized,
  security: { session: sessionCookie },
}) {}

export class UsernameTaken extends Schema.TaggedError<UsernameTaken>()(
  'UsernameTaken',
  {},
  { httpApiStatus: 409 },
) {}

const Username = Schema.String.check(Schema.isPattern(/^[a-z0-9_-]{1,32}$/));
const User = Schema.Struct({ userId: Schema.String });

export const Passkeys = makePasskeyGroup('passkeys', Authentication, {
  prefix: '/api/auth',
  registerBegin: { username: Username },
  registerBeginErrors: [UsernameTaken],
  registerFinishSuccess: User,
  registerFinishErrors: [UsernameTaken],
  authenticateFinishSuccess: User,
});

export const Api = HttpApi.make('app').add(Passkeys);
```

| Endpoint              | Method and path                  | What it does                                       |
| --------------------- | -------------------------------- | -------------------------------------------------- |
| `registerOptions`     | `POST /register/options`         | starts a sign-up, with your `registerBegin` fields |
| `register`            | `POST /register`                 | finishes it and calls `onRegistered`               |
| `authenticateOptions` | `POST /authenticate/options`     | starts a sign-in                                   |
| `authenticate`        | `POST /authenticate`             | finishes it and calls `onAuthenticated`            |
| `addOptions`          | `POST /passkeys/options`         | starts adding a passkey to a signed-in user        |
| `add`                 | `POST /passkeys`                 | finishes it, stores the passkey and answers it     |
| `list`                | `GET /passkeys`                  | the signed-in user's passkeys, oldest first        |
| `remove`              | `DELETE /passkeys/:credentialId` | removes one of them                                |

The three that start something answer `{ challengeId, options }`. The ones that finish it take `{ challengeId, response }`,
where `response` is what the browser returned. `add` also takes an optional `name`. The last four run behind your
middleware.

## The server

`makePasskeyHandlers` implements the group. The hooks are your part of it. `Accounts` and `Sessions` stand for your own
services.

```ts
// handlers.ts
import { PasskeyAlreadyRegistered } from '@ionaru/effect-passkeys/api';
import { makePasskeyHandlers } from '@ionaru/effect-passkeys/server';
import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';

import { Accounts } from './accounts.ts';
import { Api, CurrentSession, sessionCookie, UsernameTaken } from './api.ts';
import { Sessions } from './sessions.ts';

const startSession = (userId: string) =>
  Effect.gen(function* () {
    const sessions = yield* Sessions;
    const sessionId = yield* sessions.create(userId); // always a new ID, see below
    yield* HttpApiBuilder.securitySetCookie(sessionCookie, sessionId, {
      path: '/',
      sameSite: 'lax',
    });
  });

export const PasskeysLive = makePasskeyHandlers(Api, Api.groups.passkeys, {
  hooks: {
    onRegisterBegin: ({ username }) =>
      Effect.gen(function* () {
        const accounts = yield* Accounts;
        if (yield* accounts.hasUsername(username)) {
          return yield* new UsernameTaken();
        }
        return { userId: crypto.randomUUID(), username };
      }),
    onRegistered: ({ userId, username, passkey }) =>
      Effect.gen(function* () {
        const accounts = yield* Accounts;
        // One transaction that only inserts: the account and its first passkey, or nothing.
        const outcome = yield* accounts.create({ userId, username, passkey });
        if (outcome === 'username-taken') {
          return yield* new UsernameTaken();
        }
        if (outcome === 'duplicate-passkey') {
          return yield* new PasskeyAlreadyRegistered();
        }
        yield* startSession(userId);
        return { userId };
      }),
    onAuthenticated: ({ userId }) => Effect.as(startSession(userId), { userId }),
  },
  currentUserId: CurrentSession.useSync(({ userId }) => userId),
  recheckSession: Effect.gen(function* () {
    const sessions = yield* Sessions;
    const { sessionId } = yield* CurrentSession;
    yield* sessions.find(sessionId); // fails with Unauthorized when the session has ended
  }),
});
```

- `onRegisterBegin` says who creates an account. The user ID must be new. It becomes the user handle, which authenticators
  store in readable form: at most 64 bytes, and never an email address or another personal detail.
- `onRegistered` creates the account and stores its first passkey. Nothing is stored before it.
- `onAuthenticated` starts a session. It gets the passkey as this sign-in leaves it, and `userVerified`.
- `onRemoved` is optional and runs after a passkey was removed, for example to end the user's other sessions.
- `currentUserId` reads the signed-in user from what your middleware provides.
- `recheckSession` looks at the session once more, right before a passkey is added or removed. Pass `Effect.void` when there
  is nothing to check.

`securitySetCookie` makes the cookie `HttpOnly` and `Secure`. Safari drops a `Secure` cookie on `http://localhost`, so pass
`secure: false` there, in development only.

Then provide the services and serve the API. The example uses Node, with `@effect/platform-node`. `sessions.ts` and
`database.ts` are your own as well: `AuthenticationLive` implements the `Authentication` middleware and provides
`CurrentSession`, and `DatabaseLive` provides the database that the other services use.

```ts
// server.ts
import { createServer } from 'node:http';

import { NodeHttpServer, NodeRuntime } from '@effect/platform-node';
import {
  PasskeyChallenges,
  PasskeyConfig,
  passkeyRouterConfig,
} from '@ionaru/effect-passkeys/server';
import { ByteSize, Layer } from 'effect';
import { HttpRouter, HttpServerRequest } from 'effect/http';
import { HttpApiBuilder } from 'effect/http-api';

import { AccountsLive } from './accounts.ts';
import { Api } from './api.ts';
import { DatabaseLive } from './database.ts';
import { PasskeysLive } from './handlers.ts';
import { AuthenticationLive, SessionsLive } from './sessions.ts';
import { PasskeyStoreLive, PasskeyUnitOfWorkLive } from './storage.ts';

const PasskeyConfigLive = PasskeyConfig.layer({
  rpId: 'localhost',
  rpName: 'Example',
  expectedOrigin: 'http://localhost:3000',
});

const ApiLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(PasskeysLive),
  Layer.provide(AuthenticationLive),
  Layer.provide([
    PasskeyConfigLive,
    PasskeyChallenges.memory(),
    PasskeyStoreLive,
    PasskeyUnitOfWorkLive,
    // Without this, Effect reads a body of any size.
    Layer.succeed(HttpServerRequest.MaxBodySize)(ByteSize.kibibytes(64)),
  ]),
  Layer.provide([AccountsLive, SessionsLive]),
  Layer.provide(DatabaseLive),
);

HttpRouter.serve(ApiLive, { routerConfig: passkeyRouterConfig }).pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { port: 3000 })),
  Layer.launch,
  NodeRuntime.runMain,
);
```

**Pass `passkeyRouterConfig`** to `HttpRouter.serve` or `HttpRouter.toWebHandler`. Effect's router skips path parameters of
more than 100 characters, and a credential ID can be longer. Removing such a passkey would answer 404.

### The services you provide

- **`PasskeyConfig`**: `rpId` is the bare host name of your site, `expectedOrigin` the origin or origins it runs on. In
  development, use `localhost` and an origin such as `http://localhost:3000`: browsers refuse passkeys on an IP address.
  `keepLastPasskey` (default true) refuses removing a user's only passkey. `defaultPasskeyName` (default `Passkey`) names
  one that is added without a name. The layer checks the settings when it is built. For settings from Effect's `Config`, use
  `Layer.unwrap(Effect.map(settings, PasskeyConfig.layer))`.
- **`PasskeyStore`**: your passkey table. [Storage](/packages/effect/docs/storage.md) has a complete example. Three methods
  must be atomic, and the first two carry the security of the whole:
  - `createPasskey` answers `created`, or `duplicate` when **any** user already has that credential ID. It never overwrites:
    the browser chooses the ID, so overwriting would give someone else's account away. `onRegistered` stores the first
    passkey under the same rule.
  - `updateCounter(userId, credentialId, expected, next, usedAt)` writes only while the stored counter still is `expected`,
    and answers whether a passkey of that user matched. Compare the ID with its exact case.
  - `deletePasskey(userId, credentialId, keepLast)` must not delete the user's only passkey when `keepLast` is true, also
    when two removals run at the same moment.
- **`PasskeyUnitOfWork`**: your transaction. The library runs three things in one: storing the counter with
  `onAuthenticated`, adding a passkey with `recheckSession`, and removing one with `recheckSession` and `onRemoved`.
  `PasskeyUnitOfWork.fromTransaction` makes one from a function that runs an effect in a transaction.
  `PasskeyUnitOfWork.none` is for a store without transactions, whose methods are then atomic by themselves.
- **`PasskeyChallenges`**: where pending challenges are kept. `PasskeyChallenges.memory()` works for a server that runs as
  one process. With more than one, provide the service on something they share: `take` must return an entry and remove it in
  one atomic step, so that no challenge works twice. A ceremony that is never finished leaves its entry behind, so delete
  entries after their `expiresAt`.

## The browser

```ts
// browser.ts
import { createPasskey, PasskeyFailure, usePasskey } from '@ionaru/effect-passkeys/client';
import { Data, Effect } from 'effect';
import { FetchHttpClient } from 'effect/http';
import { HttpApiClient } from 'effect/http-api';

import { Api } from './api.ts';

export class PromptFailed extends Data.TaggedError('PromptFailed')<{
  readonly failure: PasskeyFailure;
}> {}

export const signUp = (username: string) =>
  Effect.gen(function* () {
    const client = yield* HttpApiClient.make(Api);
    const { challengeId, options } = yield* client.passkeys.registerOptions({
      payload: { username },
    });
    const result = yield* Effect.promise(() => createPasskey(options));
    if (result._tag === 'Failed') {
      return yield* new PromptFailed({ failure: result.failure });
    }
    const { response } = result;
    return yield* client.passkeys.register({ payload: { challengeId, response } });
  }).pipe(Effect.provide(FetchHttpClient.layer));

export const signIn = Effect.gen(function* () {
  const client = yield* HttpApiClient.make(Api);
  const { challengeId, options } = yield* client.passkeys.authenticateOptions();
  const result = yield* Effect.promise(() => usePasskey(options)); // the browser shows the visitor's passkeys
  if (result._tag === 'Failed') {
    return yield* new PromptFailed({ failure: result.failure });
  }
  const { response } = result;
  return yield* client.passkeys.authenticate({ payload: { challengeId, response } });
}).pipe(Effect.provide(FetchHttpClient.layer));
```

`createPasskey` and `usePasskey` never reject. They answer `Ok` with the `response`, or `Failed` with one of five causes:
`cancelled` (also when the prompt timed out), `already_registered`, `unsupported`, `misconfigured` and `failed`.
They work with any HTTP client: send the `response` back as JSON with the `challengeId`. `passkeysSupported()` tells whether
the browser has passkeys at all.

## Errors

A failed ceremony answers `{ _tag }`, and the generated client fails with the error itself.

| Error                       | Status | Meaning                                                       |
| --------------------------- | ------ | ------------------------------------------------------------- |
| `PasskeyChallengeInvalid`   | 400    | The challenge is unknown, expired or used, or of another user |
| `PasskeyVerificationFailed` | 401    | The response did not verify                                   |
| `PasskeyUnknownCredential`  | 404    | The passkey is not stored here, for example after removal     |
| `PasskeyAlreadyRegistered`  | 409    | The passkey is already stored                                 |
| `PasskeyLastCredential`     | 409    | It is the user's only passkey, and `keepLastPasskey` is on    |

Why a response did not verify stays on the server: it is logged as a warning, for example that the origin is wrong. A
payload that does not match the schemas is a 400 without a tag, and a body that is not `application/json` a 415. A failing
database is a defect, so a 500.

## What to know before you go live

- **Create a new session** when someone signs up or signs in, never reuse the ID the visitor came with. Otherwise an
  attacker who planted a session ID in the visitor's browser shares their session.
- **Set the session cookie last** in a hook. Effect sends it even when the hook fails after it.
- **Usernames are not checked for being free.** The client chooses the name.
  - When names must be unique, refuse a taken one in `onRegisterBegin`. That runs before the prompt, so no unusable passkey
    stays on the device. Let a unique column refuse it as well, for two sign-ups at the same moment.
  - Never look an account up by that name in `onRegistered`: anyone could add their passkey to it.
  - A username must not be blank, and it needs a maximum length, because the challenge store keeps it: `@ionaru/passkeys`
    uses 256 characters. Let the schema of your field refuse the rest.
  - Anyone can start a sign-up, also someone who is signed in, and then switches to the new account. To refuse that, read
    the session cookie from `HttpServerRequest` in `onRegisterBegin`. Your middleware does not run there.
- **List your origins** in `expectedOrigin`: a subdomain and another port are different origins. Never take one from the
  request.
- **User verification is required** by default: a fingerprint, face or PIN. Set `userVerification: 'preferred'` to also
  accept devices without it, and read `userVerified` in the hooks.
- **Iframes on other sites are refused**, unless you set `expectedTopOrigin`. Safari does not report the outer site, so any
  site passes there once it is set: send a `frame-ancestors` directive as well.
- **Give every group its own `PasskeyChallenges`** when one server has two passkey groups with different rules for signing
  up. A challenge does not know its group, so a sign-up that starts in one could finish in the other.
- **Limit the request rate** of the endpoints that start a ceremony. Each start stores a challenge.
- **Keep the body limit** of the example. Effect has none by default, and 64 KB is enough for these endpoints.
- **Protect adding a passkey.** A new passkey gives lasting access to the account, so consider asking for a recent sign-in
  in your middleware or `recheckSession`.

## Without the HTTP endpoints

`beginRegistration`, `finishRegistration`, `beginAuthentication`, `finishAuthentication`, `beginAddPasskey`,
`finishAddPasskey`, `listPasskeys` and `removePasskey` are the same ceremonies as Effects, for an RPC server or your own
endpoints. Three things are then up to you:

- A challenge is not tied to the browser that started it. An endpoint that finishes a ceremony must refuse every media type
  but `application/json`, a missing one as well, or check the `Origin` header.
- Decode what the client sends: the response with `RegistrationResponseSchema` or `AuthenticationResponseSchema`, the name
  of a passkey with `PasskeyNameSchema`, and the username with your own schema. A blank username is a defect in
  `beginRegistration`.
- Pass a `recheck` to `finishAddPasskey` and `removePasskey` when a session can end while the request waits. It runs first
  in the unit of work.

## Tests

`@ionaru/passkeys/testing` has a software authenticator with real keys and signatures, so your tests can go through the
whole server:

```ts
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';

const authenticator = createSoftAuthenticator({
  origin: 'https://example.com',
  rpId: 'example.com',
});
const { credential, response } = await authenticator.register(registrationOptions);
const signIn = await authenticator.authenticate(authenticationOptions, credential);
```

Send `response`, or `signIn`, as the `response` of the finish request. Add `@ionaru/passkeys` as a development dependency
for it.

It does not apply the rules of a browser, and its keys are not protected, so use it in tests only.

## License

MIT
