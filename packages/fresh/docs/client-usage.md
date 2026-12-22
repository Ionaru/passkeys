# Client

The browser client calls the endpoints and runs the browser's passkey prompt. It has no UI. Use it in islands.

```ts
import { createPasskeyClient } from '@ionaru/fresh-passkeys/client';

const passkeys = createPasskeyClient();
```

[Getting started](./getting-started.md#6-the-island) has a complete island.

## Paths

The client uses `/api/auth` by default. If you changed `basePath` or `paths` on the server, pass the same values:

```ts
const passkeys = createPasskeyClient({
  basePath: '/auth',
  paths: { register: '/sign-up' },
});
```

The client can only call its own site: a full URL or a relative path throws a `TypeError`. Requests are sent with
`credentials: 'same-origin'`, so the session cookie goes along.

## Methods

| Method               | Resolves with      | What it does                                      |
| -------------------- | ------------------ | ------------------------------------------------- |
| `register(username)` | `{ userId }`       | A new account with its first passkey              |
| `login<User>()`      | `{ user }`         | Sign-in: the browser shows the visitor's passkeys |
| `addPasskey()`       | `{ credentialId }` | One more passkey for the signed-in user           |

`userId` and `user` are what your `onRegistered` and `onAuthenticated` hooks answered. `User` is not checked:

```ts
const { user } = await passkeys.login<{ userId: string; username: string }>();
```

The methods also work when you take them off the object.

## Errors

All three methods reject when something fails. There are two kinds.

### The server refused: `PasskeyRequestError`

It has `status`, `message` (the text from the server) and `_tag`.

`_tag` names a failed ceremony, see [the list](./troubleshooting.md#status-codes). It is `undefined` for refused input, a
missing session, a server fault and answers of your own hooks. Branch on `_tag` or `status`, never on the text.

### The browser failed: `toPasskeyFailure`

A closed prompt, an authenticator that already has a passkey or a browser without passkeys reject with the browser's own
error. `toPasskeyFailure` names the cause:

| `PasskeyFailure`    | Value                  | Meaning                                                    |
| ------------------- | ---------------------- | ---------------------------------------------------------- |
| `Cancelled`         | `'cancelled'`          | The user closed the prompt, it timed out or it was aborted |
| `AlreadyRegistered` | `'already_registered'` | The authenticator already has a passkey for this account   |
| `Unsupported`       | `'unsupported'`        | The browser or authenticator cannot do what was asked      |
| `Misconfigured`     | `'misconfigured'`      | The options do not fit the site, such as a wrong `rpId`    |
| `Failed`            | `'failed'`             | Anything else, also a network error                        |

Use this, and not error codes or names, because browsers report a closed prompt in different ways.

```ts
import {
  PasskeyFailure,
  PasskeyRequestError,
  toPasskeyFailure,
} from '@ionaru/fresh-passkeys/client';

try {
  await passkeys.login();
} catch (error) {
  if (error instanceof PasskeyRequestError) {
    if (error._tag === 'PasskeyUnknownCredential') {
      showMessage('This site does not know that passkey.');
    } else {
      showMessage('Sign-in failed.');
    }
  } else if (toPasskeyFailure(error) !== PasskeyFailure.Cancelled) {
    showMessage('Sign-in failed.');
  }
}
```

Check for `PasskeyRequestError` first: `toPasskeyFailure` answers `'failed'` for it.

`WebAuthnError` and its `WebAuthnErrorCode` are exported too, for example for your own logs. Do not use the code to
detect a closed prompt: it is often `ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY`, which says nothing by itself.

## Browsers without passkeys

```ts
import { passkeysSupported } from '@ionaru/fresh-passkeys/client';
```

Use it to hide the buttons. Call it in the browser, for example in `useEffect`: on the server it is `false`. The methods
check it themselves and reject as `unsupported` before they send anything.

Passkeys need a secure context: `https`, or `localhost` in development.

## Adding a passkey

`addPasskey()` needs a signed-in user. Show the button only then. Without a session the server answers 401.

## Types

`PasskeyClient`, `PasskeyClientConfig`, `PasskeyEndpointConfig`, `PasskeyPaths` and `WebAuthnErrorCode`.
