# Getting started

This guide builds a small Fresh app with sign-up, sign-in, sign-out and a button to add a passkey.

It keeps everything in memory, so a restart forgets all accounts. Before you go live, replace the two stores (see
[storage-port.md](./storage-port.md)) and the sessions.

## 1. Create the app and add the packages

```sh
deno run -Ar jsr:@fresh/init
```

Then, in the new project:

```sh
deno add jsr:@ionaru/fresh-passkeys jsr:@std/http
```

You write or replace these files:

```
main.ts                 the server
utils.ts                the type of the request state
sessions.ts             sessions with a cookie
memory_store.ts         users and passkeys, in memory
islands/Passkeys.tsx    the buttons
routes/index.tsx        the page
```

Keep the other files of the template. If a template file uses a field of the old `State`, remove that file or that line.

## 2. The request state

Your middleware fills this, and the passkey hooks receive it.

```ts
// utils.ts
import { createDefine } from 'fresh';

export interface State {
  sessionId: string | null;
  userId: string | null;
}

export const define = createDefine<State>();
```

## 3. Sessions

The package has no sessions. This is a small but safe version.

```ts
// sessions.ts
import { deleteCookie, getCookies, setCookie } from '@std/http/cookie';

const secure = (Deno.env.get('ORIGIN') ?? '').startsWith('https:');
/** `__Host-` makes browsers refuse a cookie with this name that a subdomain tries to set. */
const cookieName = secure ? '__Host-session' : 'session';
const sessionTimeToLiveSeconds = 60 * 60 * 24;

interface Session {
  readonly userId: string;
  readonly expiresAt: number;
}

const sessions = new Map<string, Session>();

/** The user of a session that has not ended. */
export function sessionUserId(sessionId: string | null): string | null {
  const session = sessions.get(sessionId ?? '');
  return session && Date.now() < session.expiresAt ? session.userId : null;
}

export function readSession(request: Request): { sessionId: string; userId: string } | null {
  const sessionId = getCookies(request.headers)[cookieName] ?? null;
  const userId = sessionUserId(sessionId);
  return sessionId !== null && userId !== null ? { sessionId, userId } : null;
}

/** Always a new session ID, so that an ID that someone planted before is worthless. */
export function startSession(previousSessionId: string | null, userId: string): Headers {
  if (previousSessionId !== null) {
    sessions.delete(previousSessionId);
  }
  const sessionId = crypto.randomUUID();
  sessions.set(sessionId, { userId, expiresAt: Date.now() + sessionTimeToLiveSeconds * 1000 });
  const headers = new Headers();
  setCookie(headers, {
    name: cookieName,
    value: sessionId,
    path: '/',
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    maxAge: sessionTimeToLiveSeconds,
  });
  return headers;
}

export function endSession(sessionId: string | null): Headers {
  if (sessionId !== null) {
    sessions.delete(sessionId);
  }
  const headers = new Headers();
  deleteCookie(headers, cookieName, { path: '/', secure });
  return headers;
}
```

## 4. Users and passkeys

`PasskeyStore` is what the package reads and writes. `createAccount` and `hasUsername` are your own methods.

```ts
// memory_store.ts
import { PasskeyAlreadyRegistered } from '@ionaru/fresh-passkeys/server';
import type { CreatePasskeyResult, NewPasskey, PasskeyStore } from '@ionaru/fresh-passkeys/server';

/** For development: everything is lost on a restart. */
export class MemoryStore implements PasskeyStore {
  private readonly passkeys = new Map<string, NewPasskey>();
  private readonly usernames = new Map<string, string>();

  findPasskey(credentialId: string): NewPasskey | null {
    return this.passkeys.get(credentialId) ?? null;
  }

  listPasskeys(userId: string): NewPasskey[] {
    return [...this.passkeys.values()].filter((passkey) => passkey.userId === userId);
  }

  createPasskey(passkey: NewPasskey): CreatePasskeyResult {
    if (this.passkeys.has(passkey.credentialId)) {
      return 'duplicate';
    }
    this.passkeys.set(passkey.credentialId, passkey);
    return 'created';
  }

  updateCounter(userId: string, credentialId: string, expected: number, next: number): boolean {
    const passkey = this.passkeys.get(credentialId);
    if (passkey?.userId !== userId || passkey.counter !== expected) {
      return false;
    }
    this.passkeys.set(credentialId, { ...passkey, counter: next });
    return true;
  }

  findUsername(userId: string): string | null {
    return this.usernames.get(userId) ?? null;
  }

  hasAnyPasskeys(): boolean {
    return this.passkeys.size > 0;
  }

  hasUsername(username: string): boolean {
    const wanted = username.toLowerCase();
    return [...this.usernames.values()].some((taken) => taken.toLowerCase() === wanted);
  }

  /** The account and its first passkey, or nothing. There is no `await` in between. */
  createAccount(username: string, passkey: NewPasskey): 'created' | 'username-taken' {
    if (this.hasUsername(username)) {
      return 'username-taken';
    }
    if (this.createPasskey(passkey) === 'duplicate') {
      throw new PasskeyAlreadyRegistered();
    }
    this.usernames.set(passkey.userId, username);
    return 'created';
  }
}
```

## 5. The server

The order matters: session middleware, then `passkeyAuth`, then `app.fsRoutes()`.

```ts
// main.ts
import { App, staticFiles } from 'fresh';
import { createMemoryChallengeStore, passkeyAuth } from '@ionaru/fresh-passkeys/server';

import { MemoryStore } from './memory_store.ts';
import { endSession, readSession, sessionUserId, startSession } from './sessions.ts';
import type { State } from './utils.ts';

// The address in the browser. Set ORIGIN in production, for example https://example.com.
const origin = Deno.env.get('ORIGIN') ?? 'http://localhost:5173';

const store = new MemoryStore();

export const app = new App<State>();

app.use(staticFiles());

app.use(async (context) => {
  const session = readSession(context.req);
  context.state.sessionId = session?.sessionId ?? null;
  context.state.userId = session?.userId ?? null;
  return await context.next();
});

passkeyAuth(app, {
  // Passkeys belong to this host name. Never change it once people have registered.
  rpId: new URL(origin).hostname,
  rpName: 'Example',
  expectedOrigin: origin,
  store,
  challenges: createMemoryChallengeStore(),
  validateUsername: (username) => {
    if (!/^[a-z0-9_.-]{3,32}$/i.test(username)) {
      return 'Use 3 to 32 letters, digits, dots, dashes or underscores';
    }
    return store.hasUsername(username) ? 'Username is taken' : null;
  },
  // Looks again, because the session can end while the request is under way.
  getSessionUserId: (state) => sessionUserId(state.sessionId),
  onRegistered: ({ pendingUserId, username, ...credential }, state) => {
    // Always a new account. Never look one up by `username`: anyone can send any name.
    const outcome = store.createAccount(username, { userId: pendingUserId, ...credential });
    if (outcome === 'username-taken') {
      return Response.json({ error: 'Username is taken' }, { status: 409 });
    }
    return Response.json(
      { userId: pendingUserId },
      { status: 201, headers: startSession(state.sessionId, pendingUserId) },
    );
  },
  onAuthenticated: (userId, state) =>
    Response.json(
      { user: { userId, username: store.findUsername(userId) } },
      { headers: startSession(state.sessionId, userId) },
    ),
});

app.post(
  '/api/auth/logout',
  (context) => new Response(null, { status: 204, headers: endSession(context.state.sessionId) }),
);

app.fsRoutes();
```

The browser client reads `userId` from the answer of `onRegistered`, and `user` from the answer of `onAuthenticated`.
Send both as JSON.

## 6. The island

```tsx
// islands/Passkeys.tsx
import { useEffect, useState } from 'preact/hooks';
import {
  createPasskeyClient,
  PasskeyFailure,
  PasskeyRequestError,
  passkeysSupported,
  toPasskeyFailure,
} from '@ionaru/fresh-passkeys/client';

const passkeys = createPasskeyClient();

function describeFailure(error: unknown): string {
  if (error instanceof PasskeyRequestError) {
    if (error._tag === 'PasskeyNoneRegistered') {
      return 'There are no passkeys yet. Create an account first.';
    }
    // Without a tag the text says what is wrong, such as "Username is taken".
    return error._tag || error.status >= 500 ? 'That did not work. Try again.' : error.message;
  }
  switch (toPasskeyFailure(error)) {
    case PasskeyFailure.Cancelled: {
      return 'The passkey prompt was closed.';
    }
    case PasskeyFailure.AlreadyRegistered: {
      return 'This device already has a passkey for your account.';
    }
    case PasskeyFailure.Unsupported: {
      return 'This browser or device cannot use passkeys here.';
    }
    default: {
      return 'That did not work. Try again.';
    }
  }
}

export default function Passkeys({ signedIn }: { readonly signedIn: boolean }) {
  const [username, setUsername] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [supported, setSupported] = useState(true);

  // Only the browser knows. The server renders the island as well.
  useEffect(() => setSupported(passkeysSupported()), []);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      setMessage(describeFailure(error));
    } finally {
      setBusy(false);
    }
  }

  if (!supported) {
    return <p>This browser does not support passkeys.</p>;
  }

  return (
    <div>
      {signedIn ? (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await passkeys.addPasskey();
                setMessage('Passkey added.');
              })
            }
          >
            Add another passkey
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await fetch('/api/auth/logout', { method: 'POST' });
                location.reload();
              })
            }
          >
            Sign out
          </button>
        </>
      ) : (
        <>
          <input
            value={username}
            onInput={(event) => setUsername(event.currentTarget.value)}
            placeholder="Username"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await passkeys.register(username);
                location.reload();
              })
            }
          >
            Create account
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await passkeys.login();
                location.reload();
              })
            }
          >
            Sign in
          </button>
        </>
      )}
      <p role="status">{message}</p>
    </div>
  );
}
```

## 7. The page

```tsx
// routes/index.tsx
import Passkeys from '../islands/Passkeys.tsx';
import { define } from '../utils.ts';

export default define.page(function Home(context) {
  return (
    <main>
      <h1>{context.state.userId === null ? 'Welcome' : 'You are signed in'}</h1>
      <Passkeys signedIn={context.state.userId !== null} />
    </main>
  );
});
```

## 8. Run it

```sh
deno task dev
```

Open `http://localhost:5173`. The task may print `127.0.0.1`: use `localhost`, because browsers refuse passkeys on an IP
address. If the server uses another port, set `ORIGIN` to match:

```sh
ORIGIN=http://localhost:5174 deno task dev
```

In production, set `ORIGIN` to the public `https` address. Without it every ceremony fails.

## Before you go live

- **Use real storage.** See [storage-port.md](./storage-port.md). The account and its first passkey belong in one
  transaction. When usernames must be unique, as in this example, a unique column must refuse a taken one, because two
  sign-ups can pass `validateUsername` at the same moment.
- **Keep sessions where all your servers can read them.** The memory store for challenges also works for one process
  only.
- **Limit the request rate** of the endpoints, so that one client cannot fill your storage with challenges. Cover everything
  below `/api/auth` and every method: Fresh also answers `HEAD`, a slash at the end and doubled slashes.
- **Ask for a recent sign-in before adding a passkey.** A new passkey gives lasting access to the account. See
  [configuration.md](./configuration.md#getsessionuserid).
- **Forbid other sites to frame your pages** with the `frame-ancestors` directive of a Content Security Policy, against
  clickjacking.
