# Troubleshooting

First look at the server log, or at what [`onError`](./configuration.md#onerror) received. The client only gets a fixed
text.

## Status codes

A failed ceremony answers `{ _tag, error }`:

| `_tag`                       | Status | Meaning                                                              |
| ---------------------------- | ------ | -------------------------------------------------------------------- |
| `PasskeyChallengeInvalid`    | 400    | The challenge is unknown, expired, used or made for another ceremony |
| `PasskeyChallengeNotOwned`   | 401    | The challenge was made for another signed-in user                    |
| `PasskeyMissingCredentialId` | 401    | The sign-in response has no credential ID                            |
| `PasskeyCredentialIdTooLong` | 401    | The new credential ID is longer than WebAuthn allows                 |
| `PasskeyVerificationFailed`  | 401    | The response did not verify                                          |
| `PasskeyUnknownCredential`   | 404    | The passkey is not stored here                                       |
| `PasskeyNoneRegistered`      | 404    | Nobody has a passkey yet (only with `hasAnyPasskeys`)                |
| `PasskeyAlreadyRegistered`   | 409    | The passkey is already stored                                        |

Everything else answers `{ error }` without a tag:

| Status | When                                                                                                                   |
| ------ | ---------------------------------------------------------------------------------------------------------------------- |
| 400    | Bad JSON, a missing field, a blank or too long username, a `validateUsername` text, another username than at the start |
| 401    | `Unauthorized`: add-passkey without a signed-in user                                                                   |
| 413    | The body is larger than 65536 bytes                                                                                    |
| 415    | The `POST` is not `application/json`                                                                                   |
| 500    | `Internal server error`: a store or hook failed, or a setting or stored record is wrong                                |

Your hooks choose their own statuses. A Fresh `HttpError` is answered by Fresh.

## Sign-up or sign-in fails with 401

**Cause:** most often the origin. The log shows both:

```
passkeys: 401 PasskeyVerificationFailed: Unexpected response origin "https://app.example.com", expected one of: https://example.com
```

**Fix:** put the origin of the browser's address bar in [`expectedOrigin`](./configuration.md#expectedorigin), after you
checked that it is yours. Do not change `rpId` on a live site: that orphans every passkey.

Other causes that the log names:

- `The ceremony ran in a cross-origin iframe`: see [`expectedTopOrigin`](./configuration.md#expectedtoporigin).
- `Unexpected RP ID hash`: the passkey was made for another `rpId`.
- `User verification was required` (sign-up) or `User verification required` (sign-in): the authenticator did not verify
  the user. See
  [`userVerification`](./configuration.md#userverification).
- `Response counter value ... was lower than expected`: the signature counter did not go up, which can mean a cloned
  authenticator. A counter that stays 0 is fine.
- `Another sign-in changed the counter, or the passkey was removed`: two sign-ins at the same moment, the passkey was
  removed, `findPasskey` reads old data, or `updateCounter` answers `false` when nothing changed. A counter of 0 that
  stays 0 is valid and must answer `true`.

An `updateCounter` that answers `true` for a changed counter without writing it causes no error, but silently turns off the
detection of cloned authenticators.

## `passkeyAuth` throws at startup

A `TypeError` names the setting. `rpId` is a bare lower-case host name. An origin is like `https://example.com`, without a
trailing slash or `:443`. Paths start with one slash.

## The browser prompt never appears

- The page is not a secure context. Use `https`, or `http://localhost`. An IP address such as `192.168.1.10` does not
  work.
- The request at the start failed. Look at the network tab.

## `Invalid challenge`

A challenge lives 5 minutes and works once. Start again by calling the client method again. Never repeat a `POST`.

If it happens every time, check the [`ChallengeStore`](./storage-port.md#challengestore): it must keep all fields,
including `purpose`, and return `expiresAt` as a number. With more than one server process, the memory store does not
work.

## Client requests answer 404

The client and the server have different `basePath` or `paths`, or your `App` has its own `basePath`. See
[configuration.md](./configuration.md#basepath-and-paths).

## Add-passkey answers 401 for a signed-in user

`getSessionUserId` returned `null`. The session middleware must be added with `app.use` **before** `passkeyAuth`. A
`_middleware.ts` file does not run for these endpoints.

## Add-passkey answers 500

- `The signed-in user does not exist in the store`: `findUsername` returned `null`.
- `PasskeyStore.createPasskey must answer "created" or "duplicate"`: your method answers something else.

## The endpoints answer 500 `the request body was already read`

A middleware before `passkeyAuth` read the body. Make it skip the passkey paths.

## The client rejects, or resolves without data, after a successful ceremony

The answer of your hook is not what the client reads. Answer with JSON: `{ userId }` from `onRegistered` and `{ user }`
from `onAuthenticated`. Or a redirect turned the `POST` into a `GET`, see
[the order in your app](./configuration.md#the-order-in-your-app).

## A thrown `HttpError` answers 500

Your app and this package load two copies of Fresh, so the package does not recognise your `HttpError`. Use Fresh 2.0.0
or a later 2.x version, so that there is one copy.

## 404 `PasskeyUnknownCredential`

The passkey is on the device but not in your store, for example after you removed it, or after a sign-up that failed
after the prompt. Remove it on the device. When usernames must be unique, refuse taken ones in `validateUsername`, which runs before
the prompt.

## 409 `Credential already registered`

This passkey is stored already. Sign in with it.
