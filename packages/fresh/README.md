# @ionaru/fresh-passkeys

Passkey (WebAuthn) sign-up and sign-in for [Fresh](https://usefresh.dev) 2.x.

`passkeyAuth` adds the endpoints to your app, and `createPasskeyClient` calls them from an island. Your app keeps its
own users, sessions and database. There is no UI in the package.

It is built on [`@ionaru/passkeys`](https://jsr.io/@ionaru/passkeys), which runs the WebAuthn ceremonies.

**Coming from 1.x?** Read [Upgrading to 2.0](/packages/fresh/docs/upgrading-to-2.md). Passkeys that are already registered keep working.

## Install

```sh
deno add jsr:@ionaru/fresh-passkeys
```

## Server

```ts
import { createMemoryChallengeStore, passkeyAuth } from '@ionaru/fresh-passkeys/server';

// After the middleware that loads the session, and before app.fsRoutes().
passkeyAuth(app, {
  rpId: 'example.com',
  rpName: 'Example',
  expectedOrigin: 'https://example.com',
  store, // your PasskeyStore
  challenges: createMemoryChallengeStore(), // for one server process
  // Look the session up again: it can have ended since the request came in.
  getSessionUserId: (state) => database.findSessionUserId(state.sessionId),
  validateUsername: async (username) =>
    (await database.hasUsername(username)) ? 'Username is taken' : null,
  onRegistered: async (verified, state) => {
    // Insert the account and its first passkey in one transaction, start a new session
    // and answer with { userId }.
    return await createAccountAndSession(verified, state);
  },
  onAuthenticated: async (userId, state) => {
    // Start a new session and answer with { user }.
    return await signIn(userId, state);
  },
});
```

This is a sketch. [Getting started](/packages/fresh/docs/getting-started.md) has the complete and safe version.

## Island

```ts
import { createPasskeyClient } from '@ionaru/fresh-passkeys/client';

const passkeys = createPasskeyClient();

await passkeys.register('ada'); // a new account with its first passkey
await passkeys.login(); // the browser shows the visitor's passkeys
await passkeys.addPasskey(); // one more for the signed-in user
```

## Entry points

There is no default entry point, so that server code never ends up in a browser bundle.

| Import                          | Use it in | What it has                                                            |
| ------------------------------- | --------- | ---------------------------------------------------------------------- |
| `@ionaru/fresh-passkeys/server` | server    | `passkeyAuth`, the memory challenge store, errors and the store types  |
| `@ionaru/fresh-passkeys/client` | islands   | `createPasskeyClient`, `toPasskeyFailure` and the other client helpers |

## Documentation

- [Getting started](/packages/fresh/docs/getting-started.md): a working app, step by step.
- [Configuration](/packages/fresh/docs/configuration.md): every option of `passkeyAuth`.
- [Storage](/packages/fresh/docs/storage-port.md): the two stores you implement, with Deno KV and Drizzle examples.
- [Client](/packages/fresh/docs/client-usage.md): the browser client and its errors.
- [Troubleshooting](/packages/fresh/docs/troubleshooting.md): status codes, symptoms and fixes.
- [Upgrading to 2.0](/packages/fresh/docs/upgrading-to-2.md): from 1.x.

## License

MIT
