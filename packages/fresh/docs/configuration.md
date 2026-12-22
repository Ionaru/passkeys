# Configuration

```ts
import { passkeyAuth } from '@ionaru/fresh-passkeys/server';

passkeyAuth(app, config);
```

`passkeyAuth` adds the endpoints to `app` and returns the app. The type of `config` is `PasskeyConfig<State>`, where
`State` is the state of your app. It is inferred from `app`.

It throws a `TypeError` at startup when a setting can never work: a bad `rpId`, origin, path or `userVerification`.

## The order in your app

```ts
app.use(sessionMiddleware); // 1. fills the state that the hooks read
passkeyAuth(app, config); // 2. the passkey endpoints
app.fsRoutes(); // 3. your file routes
```

- A middleware that is added **after** `passkeyAuth` does not run for the passkey endpoints. That includes
  `_middleware.ts` files, which arrive with `app.fsRoutes()`. Load the session with `app.use` before.
- Add `passkeyAuth` **before** `app.fsRoutes()`.
- No middleware before it may read the request body. The endpoints then answer 500.
- Add Fresh's `trailingSlashes('always')` **after** `passkeyAuth`. Before it, every `POST` is redirected and arrives as a
  `GET`, and `login()` resolves without a user.

## Required options

| Option             | Type                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `rpId`             | `string`                                                                                  |
| `rpName`           | `string`                                                                                  |
| `expectedOrigin`   | `string`, `readonly string[]`, or a function of the `Request` (may be async)              |
| `store`            | `PasskeyStore`, see [storage-port.md](./storage-port.md)                                  |
| `challenges`       | `ChallengeStore`, see [storage-port.md](./storage-port.md)                                |
| `getSessionUserId` | `(state: State) => string \| null` (may be async)                                         |
| `onRegistered`     | `(verified: VerifiedRegistration, state: State) => Response` (may be async)               |
| `onAuthenticated`  | `(userId: string, state: State, result: AuthenticationResult) => Response` (may be async) |

### `rpId`

The bare host name that passkeys belong to, in lower case: `example.com`, not `https://example.com` and not
`example.com:443`. An IP address is refused. In development use `localhost`.

Use a parent domain (`example.com` for an app on `app.example.com`) only when several subdomains must share passkeys.
**Never change it on a live app:** every registered passkey stops working.

### `rpName`

The name of your site. Some authenticators show it.

### `expectedOrigin`

The origins that a ceremony may run on. There is no default.

```ts
expectedOrigin: 'https://example.com',
```

```ts
expectedOrigin: ['https://example.com', 'https://app.example.com'],
```

- An origin is the scheme, the host and a port that is not the default one. No path and no trailing slash.
- List every one. A subdomain and another port are different origins. Wildcards are refused.
- For a native app, add its own origin, such as `android:apk-key-hash:...`.
- Behind a proxy, use the public address.

A function is asked once for every finished ceremony:

```ts
expectedOrigin: (request) => tenantOrigins(request),
```

It must never return what it reads from the `Origin`, `Host` or `X-Forwarded-*` headers or from the request's URL,
because the caller controls those and could then relay a sign-in from another site. Use them at most to choose from a
fixed list. A function is not checked at startup, and a bad result is a 500.

### `store` and `challenges`

The storage for passkeys and for pending challenges. One object may implement both. For a server that runs as one process,
`createMemoryChallengeStore()` is enough:

```ts
import { createMemoryChallengeStore } from '@ionaru/fresh-passkeys/server';

const challenges = createMemoryChallengeStore({ capacityPerPurpose: 10_000 });
```

| Option               | Default   | Meaning                                                                                                  |
| -------------------- | --------- | -------------------------------------------------------------------------------------------------------- |
| `capacityPerPurpose` | `100_000` | Pending challenges kept for each of sign-up, sign-in and add-passkey. A full one drops the oldest entry. |

With more than one process, or with Deno Deploy, the request that finishes a ceremony can reach another instance than the
one that started it. Share the challenges then.

### `getSessionUserId`

The signed-in user, or `null`. **Only the two add-passkey requests call it.** Sign-up and sign-in do not, so it does not
protect anything else in your app.

Look the session up here instead of passing on what a middleware loaded: a client can send the request slowly, and the
session can end meanwhile.

It is also the place to ask for a recent sign-in, because a new passkey gives lasting access to the account:

```ts
getSessionUserId: async (state) => {
  const session = await findSession(state.sessionId);
  return session && Date.now() - session.signedInAt < recentSignInMilliseconds
    ? session.userId
    : null;
},
```

`null` gives a 401 `Unauthorized`.

### `onRegistered`

Runs after a sign-up is verified. Nothing is stored yet, and no account exists. You create the account, store the passkey,
start a session and answer.

`verified` has:

| Field           | Type                | Meaning                                                              |
| --------------- | ------------------- | -------------------------------------------------------------------- |
| `pendingUserId` | `string`            | A random ID for the new user. Best used as the user's ID.            |
| `username`      | `string`            | The name the client chose, trimmed. Nothing checked that it is free. |
| `credentialId`  | `string`            | base64url                                                            |
| `publicKey`     | `string`            | COSE key, base64url                                                  |
| `counter`       | `number`            | The first signature counter                                          |
| `transports`    | `readonly string[]` | How the browser can reach the authenticator                          |
| `userHandle`    | `string`            | The user handle of the passkey, base64url. Store it.                 |
| `backedUp`      | `boolean`           | Whether the passkey is synced or backed up                           |
| `userVerified`  | `boolean`           | Whether the authenticator verified the user                          |

The rules:

- Insert a new account. Never look one up by `username`: anyone could then add their passkey to it.
- Store the account and the passkey in one transaction, or neither.
- The passkey insert must never overwrite. When the credential ID exists, roll back, start no session and
  `throw new PasskeyAlreadyRegistered()`. That answers 409.
- When usernames must be unique, a unique column must refuse a taken one.
- Start a **new** session ID, so that an ID that someone planted in the browser before is worthless.
- Answer with JSON that has `userId`. The client resolves with it.

See [getting-started.md](./getting-started.md#5-the-server) for a complete hook.

### `onAuthenticated`

Runs after a sign-in is verified and the new counter is stored. Start a new session ID and answer with JSON that has
`user`. Its shape is yours.

`result` has `passkey` (the stored passkey with its new counter), `userVerified` and `backedUp`.

## Optional options

| Option              | Default                                                                                | Meaning                                        |
| ------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `validateUsername`  | none                                                                                   | Your rules for usernames                       |
| `userVerification`  | `'required'`                                                                           | Whether the authenticator must verify the user |
| `expectedTopOrigin` | none                                                                                   | Other sites that may show yours in an iframe   |
| `basePath`          | `/api/auth`                                                                            | Prefix of the endpoints                        |
| `paths`             | `{ register: '/register', addPasskey: '/add-passkey', authenticate: '/authenticate' }` | The last part of single endpoints              |
| `onError`           | logs to the console                                                                    | Receives the error behind a failed ceremony    |

`rethrow` from `@ionaru/passkeys` is not an option here: `passkeyAuth` sets it for Fresh's `HttpError`.

### `validateUsername`

```ts
validateUsername: async (username) =>
  (await database.hasUsername(username)) ? 'Username is taken' : null,
```

Return `null` to accept, or a text for the user. It may be async. It gets the name without the spaces around it, at most
256 characters. Blank names are refused before it runs.

Only the length and blanks are checked for you. When names are shown to others, refuse invisible and control characters.
When names must be unique, compare them in one form (for example NFKC and lower case), so that two names cannot look alike.

It runs when a sign-up starts and again when it finishes. When names must be unique, refuse taken ones here: that is before
the prompt, so no unusable passkey stays behind on the device.

The second argument is the state of the request, as in the other hooks. A signed-in visitor can sign up too: they get a
second account, and `onRegistered` switches their session to it. To refuse that:

```ts
validateUsername: (username, state) => (state.userId ? 'You are already signed in' : null),
```

### `userVerification`

`'required'` asks for a fingerprint, face or PIN and refuses a passkey that did not do that.

`'preferred'` also accepts authenticators without it. A stolen security key is then enough to sign in, so check
`result.userVerified` in `onAuthenticated` (and `verified.userVerified` in `onRegistered`) and ask for a second factor
when it is `false`.

### `expectedTopOrigin`

A ceremony inside an iframe of another site is refused, because that site could cover your page and trick the user into
clicking. Set this to one origin or a list to allow it.

Safari does not say which site is outside. Once this option is set, any site passes there, so also send the
`frame-ancestors` directive of a Content Security Policy.

### `basePath` and `paths`

```ts
passkeyAuth(app, {
  // ...
  basePath: '/auth',
  paths: { register: '/sign-up' }, // /auth/sign-up, the others keep their last part
});
```

`basePath` starts with one slash, or is empty for the root. Every entry of `paths` starts with a slash. A full URL is
refused.

**Give the browser client the same values**, see [client-usage.md](./client-usage.md).

If your `App` has its own `basePath` (`new App({ basePath: '/shop' })`), Fresh puts it in front of the endpoints. Keep the
server options as they are, and give the client `basePath: '/shop/api/auth'`.

### `onError`

The client gets a fixed text. The reason goes to `onError`:

```ts
onError: (error, request) => {
  // The cause can quote the client. This puts it on one line.
  const detail =
    error instanceof PasskeyError
      ? `${error._tag}: ${describeErrorForLog(error.cause ?? error)}`
      : error;
  console.error(request.method, new URL(request.url).pathname, detail);
},
```

`error` is a `PasskeyError` for a refused ceremony, with `_tag`, `status` and sometimes `cause`. Anything else is what a
store or hook threw. The message and the cause can describe your server or quote the client, so never send them to a
client. `PasskeyError` and `describeErrorForLog` come from `@ionaru/fresh-passkeys/server`.

It is not called for refused input, a missing session or an `HttpError`. It is not awaited, and its own failures are
ignored.

Without `onError`, server faults go to `console.error`. A refused ceremony gets one `console.warn` line, but only when it
has a cause, or when the challenge belongs to another user:

```
passkeys: 401 PasskeyVerificationFailed: Unexpected response origin "https://app.example.com", expected one of: https://example.com
```

### Errors thrown by your code

A hook or store method may throw Fresh's `HttpError`. Fresh then answers it. Only an `app.onError` that you added
**before** `passkeyAuth` sees it: a later one does not, and neither does an `_error.tsx`, which arrives with
`app.fsRoutes()`. The browser client cannot read a text from Fresh's answer, so to show a message, return
`Response.json({ error: 'Your text' }, { status: 403 })` from the hook instead.

A `PasskeyError` answers with its own status, such as 409 for `PasskeyAlreadyRegistered`, see
[`onRegistered`](#onregistered). Any error other than these two becomes a 500 `Internal server error`. Both go to
`onError`, not to `app.onError`.

## Endpoints

| Path                     | `GET`                               | `POST`                                  |
| ------------------------ | ----------------------------------- | --------------------------------------- |
| `/api/auth/register`     | starts a sign-up, with `?username=` | finishes it and calls `onRegistered`    |
| `/api/auth/add-passkey`  | starts adding a passkey             | finishes it and stores the passkey      |
| `/api/auth/authenticate` | starts a sign-in                    | finishes it and calls `onAuthenticated` |

| Request             | Body                                    | Success                          |
| ------------------- | --------------------------------------- | -------------------------------- |
| every `GET`         |                                         | 200 `{ challengeId, options }`   |
| `POST register`     | `{ challengeId, username, credential }` | what `onRegistered` answers      |
| `POST add-passkey`  | `{ challengeId, credential }`           | 201 `{ ok: true, credentialId }` |
| `POST authenticate` | `{ challengeId, credential }`           | what `onAuthenticated` answers   |

A `POST` must be `application/json` and at most 65536 bytes. A form on another site cannot send that media type, so
others cannot sign your visitor in to their account. `credential` is what the browser returned.

The answers that the package makes itself have `Cache-Control: no-store`. Errors are listed in
[troubleshooting.md](./troubleshooting.md#status-codes).

## Fixed settings

- A challenge is valid for 5 minutes and works once.
- New passkeys use Ed25519, ES256 or RS256. A stored passkey signs in with its own algorithm.
- A passkey is discoverable, so a sign-in needs no username.
- No attestation is asked for.
