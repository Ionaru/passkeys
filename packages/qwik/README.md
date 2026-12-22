# @ionaru/qwik-passkeys

Passkey (WebAuthn) sign-up and sign-in for [Qwik](https://qwik.dev) v2 apps with Qwik Router. Needs 2.0.0-rc.5 or later, tested with 2.0.0-rc.6. Qwik 1
(`@builder.io/qwik`) is not supported.

`passkeyAuth` is a server plugin that answers the passkey endpoints, and `createPasskeyClient` calls them from a
component. Your app keeps its own users, sessions and database. There is no UI in the package.

It is built on [`@ionaru/passkeys`](https://jsr.io/@ionaru/passkeys), which runs the WebAuthn ceremonies.

## Install

These steps are for npm. With another package manager, add the package as a dev dependency in the way it adds JSR packages.
The rest is the same.

```sh
npx jsr add --save-dev @ionaru/qwik-passkeys
```

This adds the package to `devDependencies` and `@jsr:registry=https://npm.jsr.io` to `.npmrc`. Then add
`@jsr/ionaru__passkeys` to `dependencies` yourself and install again:

```json
{
  "dependencies": {
    "@jsr/ionaru__passkeys": "^0.1.0"
  },
  "devDependencies": {
    "@ionaru/qwik-passkeys": "npm:@jsr/ionaru__qwik-passkeys@^0.1.0"
  }
}
```

- **The package goes in `devDependencies`**, because the server build bundles it. In `dependencies`, a production install
  would also install Qwik itself.
- **`@jsr/ionaru__passkeys` goes in `dependencies`, under exactly that name.** Unless your server adapter bundles every
  package, the built server imports it by that name, and an install without dev dependencies cannot start without it. An
  alias such as `@ionaru/passkeys` does not work. Keep its version range in step with the one this package asks for.

Then tell Vite to bundle the package into the server:

```ts
// vite.config.ts
import { qwikVite } from '@qwik.dev/core/optimizer';
import { qwikRouter } from '@qwik.dev/router/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [qwikRouter(), qwikVite()], // keep the plugins and settings you have
  ssr: { noExternal: ['@ionaru/qwik-passkeys'] },
});
```

Without `noExternal` the dev server does not work: it loads a second copy of Qwik and logs `Q30`.

## A complete sign-in

You add these files to your app. The example keeps accounts and sessions in memory, so a restart forgets them.
[Storage](/packages/qwik/docs/storage.md) explains how to use a database instead.

```
src/server/session.ts           sessions with a cookie
src/server/store.ts             accounts and passkeys
src/routes/plugin@auth.ts       loads the session of every request
src/routes/plugin@passkeys.ts   the passkey endpoints
src/routes/index.tsx            sign-up, sign-in, add passkey and sign-out
```

### Sessions

The package has no sessions. If your app has them, use yours, with the same rules.

```ts
// src/server/session.ts
import type { RequestEventCommon } from '@qwik.dev/router';

/** `__Host-` makes browsers refuse a cookie with this name that a subdomain tries to set. */
const cookieName = import.meta.env.DEV ? 'session' : '__Host-session';
const cookieOptions = {
  httpOnly: true,
  secure: !import.meta.env.DEV,
  sameSite: 'lax',
  path: '/',
} as const;
const sessionTimeToLiveSeconds = 60 * 60 * 24;

interface Session {
  readonly userId: string;
  readonly expiresAt: number;
}

const sessions = new Map<string, Session>();

/** The signed-in user of this request, or null. */
export function sessionUserId(event: RequestEventCommon): string | null {
  return event.sharedMap.get('userId') ?? null;
}

export function loadSession(event: RequestEventCommon): void {
  const sessionId = event.cookie.get(cookieName)?.value;
  const session = sessionId === undefined ? undefined : sessions.get(sessionId);
  if (session && Date.now() < session.expiresAt) {
    event.sharedMap.set('userId', session.userId);
  }
}

function forgetSession(event: RequestEventCommon): void {
  const sessionId = event.cookie.get(cookieName)?.value;
  if (sessionId !== undefined) {
    sessions.delete(sessionId);
  }
}

/** Always a new session ID, so that an ID that someone planted before is worthless. */
export function startSession(event: RequestEventCommon, userId: string): void {
  forgetSession(event);
  const sessionId = crypto.randomUUID();
  sessions.set(sessionId, { userId, expiresAt: Date.now() + sessionTimeToLiveSeconds * 1000 });
  event.sharedMap.set('userId', userId);
  // Last: a cookie set on `event.cookie` is sent even when something after it throws.
  event.cookie.set(cookieName, sessionId, { ...cookieOptions, maxAge: sessionTimeToLiveSeconds });
}

export function endSession(event: RequestEventCommon): void {
  forgetSession(event);
  event.sharedMap.delete('userId');
  event.cookie.set(cookieName, '', { ...cookieOptions, maxAge: 0 });
}
```

```ts
// src/routes/plugin@auth.ts
import type { RequestHandler } from '@qwik.dev/router';

import { loadSession } from '../server/session';

export const onRequest: RequestHandler = loadSession;
```

### Accounts and passkeys

`PasskeyStore` is what the package reads and writes. `createAccount` and `hasUsername` are your own methods.

```ts
// src/server/store.ts
import { PasskeyAlreadyRegistered } from '@ionaru/qwik-passkeys/server';
import type { CreatePasskeyResult, NewPasskey, PasskeyStore } from '@ionaru/qwik-passkeys/server';

/** Names are compared in this form, so that "Ada" and "ada" are one name. */
function usernameKey(username: string): string {
  return username.normalize('NFKC').toLowerCase();
}

class MemoryStore implements PasskeyStore {
  private readonly passkeys = new Map<string, NewPasskey>();
  private readonly usernames = new Map<string, string>();

  findPasskey(credentialId: string): NewPasskey | null {
    return this.passkeys.get(credentialId) ?? null;
  }

  listPasskeys(userId: string): NewPasskey[] {
    return [...this.passkeys.values()].filter((passkey) => passkey.userId === userId);
  }

  createPasskey(passkey: NewPasskey): CreatePasskeyResult {
    // Never overwrite: the browser chooses the ID, so that would give someone else's account away.
    if (this.passkeys.has(passkey.credentialId)) {
      return 'duplicate';
    }
    this.passkeys.set(passkey.credentialId, passkey);
    return 'created';
  }

  updateCounter(userId: string, credentialId: string, expected: number, next: number): boolean {
    const passkey = this.passkeys.get(credentialId);
    // Only from the value that was verified, so that two sign-ins cannot both use one counter.
    if (passkey?.userId !== userId || passkey.counter !== expected) {
      return false;
    }
    this.passkeys.set(credentialId, { ...passkey, counter: next });
    return true;
  }

  findUsername(userId: string): string | null {
    return this.usernames.get(userId) ?? null;
  }

  hasUsername(username: string): boolean {
    const wanted = usernameKey(username);
    return [...this.usernames.values()].some((taken) => usernameKey(taken) === wanted);
  }

  /** The account and its first passkey, or nothing. There is no `await` in between. */
  createAccount(username: string, passkey: NewPasskey): 'created' | 'username-taken' {
    if (this.hasUsername(username)) {
      return 'username-taken';
    }
    if (this.createPasskey(passkey) === 'duplicate') {
      throw new PasskeyAlreadyRegistered(); // answered with a 409
    }
    this.usernames.set(passkey.userId, username);
    return 'created';
  }
}

export const store = new MemoryStore();
```

### The endpoints

```ts
// src/routes/plugin@passkeys.ts
import { createMemoryChallengeStore, passkeyAuth } from '@ionaru/qwik-passkeys/server';

import { sessionUserId, startSession } from '../server/session';
import { store } from '../server/store';

// The address in the browser: the one that the dev server prints, and the one of your site.
const origin = import.meta.env.DEV ? 'http://localhost:5173' : 'https://example.com';

export const onRequest = passkeyAuth({
  // The domain that passkeys belong to. Changing it later orphans every passkey.
  rpId: new URL(origin).hostname,
  rpName: 'Example',
  expectedOrigin: origin,
  basePath: `${import.meta.env.BASE_URL}api/auth`,
  store,
  challenges: createMemoryChallengeStore(), // for one server process
  getSessionUserId: sessionUserId,
  validateUsername: async (username, event) => {
    // Without this, a signed-in visitor gets a second account and is switched to it.
    if (sessionUserId(event)) {
      return 'Sign out before you create an account';
    }
    if (!/^[a-z0-9_.-]{3,32}$/i.test(username)) {
      return 'Use 3 to 32 letters, digits, dots, dashes or underscores';
    }
    return (await store.hasUsername(username)) ? 'Username is taken' : null;
  },
  onRegistered: async ({ pendingUserId, username, ...credential }, event) => {
    // A new account. Never look one up by `username`: anyone could add their passkey to it.
    const outcome = await store.createAccount(username, { userId: pendingUserId, ...credential });
    if (outcome === 'username-taken') {
      return Response.json({ error: 'Username is taken' }, { status: 409 });
    }
    // Only now: everything that can fail comes before the session.
    startSession(event, pendingUserId);
    return Response.json({ userId: pendingUserId }, { status: 201 });
  },
  onAuthenticated: (userId, event) => {
    startSession(event, userId);
    return Response.json({ user: { userId } });
  },
});
```

When one build runs at more than one address, such as staging and production, read `origin` from your configuration.

### The page

```tsx
// src/routes/index.tsx
import {
  createPasskeyClient,
  PasskeyFailure,
  PasskeyRequestError,
  toPasskeyFailure,
} from '@ionaru/qwik-passkeys/client';
import { component$, useSignal } from '@qwik.dev/core';
import { Form, routeAction$, routeLoader$ } from '@qwik.dev/router';

import { endSession, sessionUserId } from '../server/session';

// At module level, or inside the click handler. Never in the component body, see below.
const passkeys = createPasskeyClient({ basePath: `${import.meta.env.BASE_URL}api/auth` });

function describeFailure(error: unknown): string {
  if (error instanceof PasskeyRequestError) {
    return error.message; // the server's text, such as "Username is taken"
  }
  switch (toPasskeyFailure(error)) {
    case PasskeyFailure.Cancelled:
      return 'Cancelled.';
    case PasskeyFailure.AlreadyRegistered:
      return 'This device already has a passkey for your account.';
    case PasskeyFailure.Unsupported:
      return 'This browser or device cannot use passkeys.';
    default:
      return 'Something went wrong.';
  }
}

export const useUserId = routeLoader$((event) => sessionUserId(event));

export const useSignOut = routeAction$((_data, event) => {
  endSession(event);
});

export default component$(() => {
  const userId = useUserId();
  const signOut = useSignOut();
  const username = useSignal('');
  const message = useSignal('');

  if (userId.value) {
    return (
      <main>
        <p>Signed in as {userId.value}</p>
        <button
          onClick$={async () => {
            try {
              await passkeys.addPasskey();
              message.value = 'Passkey added.';
            } catch (error) {
              message.value = describeFailure(error);
            }
          }}
        >
          Add a passkey
        </button>
        <Form action={signOut}>
          <button type="submit">Sign out</button>
        </Form>
        <p>{message.value}</p>
      </main>
    );
  }

  return (
    <main>
      <input bind:value={username} autoComplete="username" placeholder="Username" />
      <button
        onClick$={async () => {
          try {
            await passkeys.register(username.value);
            location.reload();
          } catch (error) {
            message.value = describeFailure(error);
          }
        }}
      >
        Create account
      </button>
      <button
        onClick$={async () => {
          try {
            await passkeys.login();
            location.reload();
          } catch (error) {
            message.value = describeFailure(error);
          }
        }}
      >
        Sign in
      </button>
      <p>{message.value}</p>
    </main>
  );
});
```

Start the dev server and open `http://localhost:5173`. If it prints another address, put that one in
`plugin@passkeys.ts`. Browsers refuse passkeys on an IP address, so use `localhost`, not `127.0.0.1`.

## How it fits into Qwik

### Endpoints

| Path                     | `GET`                                       | `POST`                                  |
| ------------------------ | ------------------------------------------- | --------------------------------------- |
| `/api/auth/register`     | starts a sign-up, with `?username=`         | finishes it and calls `onRegistered`    |
| `/api/auth/authenticate` | starts a sign-in                            | finishes it and calls `onAuthenticated` |
| `/api/auth/add-passkey`  | starts adding a passkey to a signed-in user | finishes it and stores the passkey      |

You write no route files for them. The plugin answers a request with exactly this method and path, without a slash at the
end, and passes every other request on.

With a base path for your app (Vite's `base`, such as `/app/`), `basePath` must be the full path, `/app/api/auth`, on the
server and in the browser, because the path of a request includes the base path. The examples get it from
`import.meta.env.BASE_URL`.

### Plugin order

- **The session plugin must sort before `plugin@passkeys.ts`.** Qwik runs the plugin files in the order of their names, and
  nothing runs after an endpoint has answered. `plugin@auth.ts` works. With the name `plugin@session.ts`, no hook sees a
  user.
- **No earlier plugin may call `event.parseBody()`.** A body can be read only once, so every `POST` would fail with a 500.

### Hooks

`onRegistered`, `onAuthenticated`, `validateUsername` and `getSessionUserId` receive Qwik Router's event of the request
(`RequestEventCommon`), so they can use `cookie`, `headers` and `sharedMap`.

- **A cookie that a hook sets on `event.cookie` is sent even when the hook then throws.** Do everything that can fail
  first and set the session cookie last, or an error answer can still sign the visitor in, for example to an account
  whose insert was rolled back.
- `onRegistered` and `onAuthenticated` answer with a `Response` that has a JSON body: `{ userId }` and `{ user }`. For a
  message to the user, answer `{ error }` with an error status.
- `event.redirect` and `event.error` must be thrown, because a returned one is a 500. The browser client cannot read
  those answers either, so navigate in the component instead.

### The browser client

Create it at module level or inside the click handler. A client that the component body creates and a handler captures
cannot be serialized: Qwik logs `Q34` and the buttons of the page are dead.

A method rejects with `PasskeyRequestError` when the server refuses. It has the `status`, and the `_tag` of a failed
ceremony. A failed prompt rejects with the browser's own error, and `toPasskeyFailure` turns that into `cancelled`,
`already_registered`, `unsupported`, `misconfigured` or `failed`. `passkeysSupported()` tells whether the browser has
passkeys.

## Usernames

The client chooses the name. The package only refuses blank names and names longer than 256 characters, so the rest is up
to your app:

- **Must names be unique?** Then do what the example does. Refuse a taken name in `validateUsername`: that runs before the
  prompt, so no unusable passkey stays on the device. Let a unique column refuse it as well, for two sign-ups at the same
  moment. If two accounts may have the same name, leave out both checks.
- **Which characters are fine?** When names are shown to others, refuse at least the ones that nobody can see.
- **Never use the name to find the account to sign in to.** Anyone can send any name.

## Before you go live

- **Replace the memory store** with your database, see [Storage](/packages/qwik/docs/storage.md). `createPasskey` and `updateCounter`
  must be atomic there.
- **Renew the session ID** at every sign-up and sign-in, or an attacker who planted a session ID in the visitor's browser
  shares the session.
- **Protect adding a passkey.** A new passkey gives lasting access to the account, so consider a recent sign-in: let
  `getSessionUserId` answer null for an older session.
- **Limit the request rate** of the endpoints that start a ceremony, because each start stores a challenge. The package
  and the example do not do that. In a proxy, cover everything below `/api/auth`: the server removes doubled slashes before
  the plugin sees the path.
- **List your origins exactly.** A function for `expectedOrigin` must not return anything it read from the request,
  because the caller controls that.
- **User verification is required** by default: a fingerprint, face or PIN. With `userVerification: 'preferred'` a stolen
  security key can be enough to sign in, so read `result.userVerified` in `onAuthenticated`.

## Production

### Qwik's origin check

Qwik refuses a `POST` whose `Origin` header differs from the origin of the request, before any plugin runs. This protects
all your forms and actions, so do not turn it off.

A second entry in `expectedOrigin` does not get past this check: a `POST` must come from the address that the server sees
for that request. With one fixed public address, as below, the server serves only that origin.

When your server does not see its public address, for example behind a proxy that ends TLS, you have to tell Qwik what it
is:

- **Node:** set the environment variable `ORIGIN`, such as `ORIGIN=https://example.com`.
- **Bun and Deno:** in 2.0.0-rc.6 `ORIGIN` does not reach the origin check, and every `POST` gets a 403
  ([QwikDev/qwik#9809](https://github.com/QwikDev/qwik/issues/9809)). Put the public origin in the request yourself. In
  your server entry, pass `toPublicRequest(request)` to `staticFile` and `router` instead of `request`:

```ts
const publicOrigin = 'https://example.com';

/** The request with the address that the browser used. */
function toPublicRequest(request: Request): Request {
  const url = new URL(request.url);
  // Never `new URL(url.pathname, publicOrigin)`: a path that starts with `//` would replace the host, and a
  // request from that other site would pass the origin check.
  return new Request(publicOrigin + url.pathname + url.search, request);
}
```

The setting `checkOrigin: 'lax-proto'` is a weaker alternative: it needs a proxy that keeps the `Host` header, and
`event.url` still says `http:`.

### Static generation

A build that generates static pages loads `plugin@passkeys.ts` too. Settings that this file reads from the environment
must then exist at build time.

Do not prerender pages that show who is signed in: everyone would get the page of the visitor at build time, who is
nobody. Exclude them in the options of your server adapter, in `adapters/*/vite.config.ts`:

```ts
ssg: { include: ['/*'], exclude: ['/'] }, // '/' is the page of the example, list your own
```

For the same reason, do not let a shared cache keep such pages.

### Installing without dev dependencies

A Node or Bun server still imports packages from `node_modules` after the build. You may install those without dev
dependencies: the `@jsr/ionaru__passkeys` line in `dependencies` is what makes the server start then. The install needs the
`.npmrc` with the JSR registry.

Some other adapters, such as the one for Deno, bundle every package. Their server needs no install.

### More than one process

`createMemoryChallengeStore` and the sessions of the example live in one process. A restart signs everybody out and drops
the sign-ins in progress. With more than one process, or on a platform that starts instances when it needs them, keep
challenges and sessions in something they share, see [Storage](/packages/qwik/docs/storage.md#challengestore).

## Options of `passkeyAuth`

`passkeyAuth` throws a `TypeError` at startup for settings that can never work.

| Option              | Value                                                                                                                                                                                                           |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rpId`              | The bare host name, such as `example.com`. Use a parent domain only when several subdomains must share passkeys. Required.                                                                                      |
| `rpName`            | The name of your site. Required.                                                                                                                                                                                |
| `expectedOrigin`    | An origin, a list, or a function of the `Request`. Required.                                                                                                                                                    |
| `store`             | Your `PasskeyStore`. Required.                                                                                                                                                                                  |
| `challenges`        | A `ChallengeStore`, or `createMemoryChallengeStore()`. Required.                                                                                                                                                |
| `getSessionUserId`  | `(event)`: the signed-in user, or null. Required.                                                                                                                                                               |
| `onRegistered`      | `(verified, event)`: creates the account with its passkey and starts a session. Required.                                                                                                                       |
| `onAuthenticated`   | `(userId, event, result)`: starts a session. Required.                                                                                                                                                          |
| `validateUsername`  | `(username, event)`: a text that refuses the name, or null.                                                                                                                                                     |
| `userVerification`  | `'required'` (default) or `'preferred'`.                                                                                                                                                                        |
| `expectedTopOrigin` | Origins of other sites that may show yours in an iframe. Without it, those ceremonies are refused.                                                                                                              |
| `basePath`          | The prefix of the endpoints, `/api/auth` by default. Give the client the same.                                                                                                                                  |
| `paths`             | Other last parts of the endpoints, each with a slash in front, such as `{ register: '/sign-up' }`. Give the client the same.                                                                                    |
| `onError`           | `(error, request)`: receives the detail of a failure. Logs to the console by default. In your own log, write `describeErrorForLog(error.cause ?? error)` for a `PasskeyError`, because it can quote the client. |

A site that frames yours can trick the user into clicking, and Safari does not report the outer site, so once
`expectedTopOrigin` is set, any site passes there. Also send the `frame-ancestors` directive of a Content Security Policy.

## Errors

A failed ceremony answers `{ _tag, error }`. Branch on `_tag`, never on the text. Clients never see the detail of an
error: it goes to `onError`. An error that a hook or the store throws is a 500, unless it is a `PasskeyError`, such as
`PasskeyAlreadyRegistered`, or comes from `event.redirect` or `event.error`.

| `_tag`                       | Status | Meaning                                                   |
| ---------------------------- | ------ | --------------------------------------------------------- |
| `PasskeyChallengeInvalid`    | 400    | The challenge is unknown, expired or used                 |
| `PasskeyChallengeNotOwned`   | 401    | The challenge was made for another signed-in user         |
| `PasskeyMissingCredentialId` | 401    | The sign-in response has no credential ID                 |
| `PasskeyCredentialIdTooLong` | 401    | The new credential ID is longer than WebAuthn allows      |
| `PasskeyVerificationFailed`  | 401    | The response did not verify                               |
| `PasskeyUnknownCredential`   | 404    | The passkey is not stored here, for example after removal |
| `PasskeyNoneRegistered`      | 404    | Nobody has a passkey yet (only with `hasAnyPasskeys`)     |
| `PasskeyAlreadyRegistered`   | 409    | The passkey is already stored                             |

Input that is refused before a ceremony starts, such as a missing username, answers `{ error }` without a tag.

## License

MIT
