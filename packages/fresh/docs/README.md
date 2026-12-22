# Documentation of `@ionaru/fresh-passkeys`

Passkey (WebAuthn) sign-up and sign-in for [Fresh](https://usefresh.dev) 2.x.

## What it does and what you do

The package does the ceremonies:

- it adds the endpoints to your app,
- it creates challenges and lets each one work once,
- it verifies what the browser sends back,
- it keeps signature counters.

Your app does the rest:

- users and sessions,
- the database, through two small interfaces: `PasskeyStore` and `ChallengeStore`,
- the UI,
- rate limits.

## Entry points

There is no default entry point, so that server code never ends up in a browser bundle.

| Import                          | Use it in | What it has                                                                                                                                   |
| ------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `@ionaru/fresh-passkeys/server` | server    | `passkeyAuth`, `createMemoryChallengeStore`, `PasskeyError`, `PasskeyAlreadyRegistered`, `PasskeyConfig` and the store types                  |
| `@ionaru/fresh-passkeys/client` | islands   | `createPasskeyClient`, `PasskeyRequestError`, `toPasskeyFailure`, `PasskeyFailure`, `passkeysSupported`, `WebAuthnError` and the client types |

Never import `/server` in an island.

## Pages

| Page                                       | What is in it                                          |
| ------------------------------------------ | ------------------------------------------------------ |
| [getting-started.md](./getting-started.md) | A working app: server, session, store and island.      |
| [configuration.md](./configuration.md)     | Every option, the endpoints and the order of your app. |
| [storage-port.md](./storage-port.md)       | The two stores, with Deno KV and Drizzle (PostgreSQL). |
| [client-usage.md](./client-usage.md)       | The browser client and error handling.                 |
| [troubleshooting.md](./troubleshooting.md) | Status codes, symptoms and fixes.                      |
| [upgrading-to-2.md](./upgrading-to-2.md)   | What changed since 1.x and what to do.                 |

## How a ceremony runs

```
Island                                   Fresh server
createPasskeyClient()  ── GET ───────►   create a challenge, challenges.saveChallenge()
                       ◄── options ───
browser passkey prompt
                       ── POST ──────►   challenges.takeChallenge(), verify, use the store
                                         onRegistered or onAuthenticated: your session
                       ◄── your answer
```

A challenge lives for five minutes and works once.
