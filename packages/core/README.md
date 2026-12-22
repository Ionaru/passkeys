# @ionaru/passkeys

Passkey (WebAuthn) sign-up and sign-in for any server and framework with Web APIs: Node, Deno, Bun and others.

The library runs the ceremonies: it creates challenges, verifies what the browser sends back and keeps signature counters.
Your application keeps its own users, sessions and database. There is no UI in it.

For Fresh, use [`@ionaru/fresh-passkeys`](https://jsr.io/@ionaru/fresh-passkeys). For Qwik v2, use
[`@ionaru/qwik-passkeys`](https://jsr.io/@ionaru/qwik-passkeys). For Effect, use
[`@ionaru/effect-passkeys`](https://jsr.io/@ionaru/effect-passkeys).

## Install

```sh
deno add jsr:@ionaru/passkeys
npx jsr add @ionaru/passkeys
pnpm add jsr:@ionaru/passkeys
```

## Entry points

There is no default entry point, so that server code never ends up in a browser bundle.

| Import                     | Use it in | What it has                                                         |
| -------------------------- | --------- | ------------------------------------------------------------------- |
| `@ionaru/passkeys/server`  | servers   | HTTP endpoints, the ceremonies, storage interfaces and errors       |
| `@ionaru/passkeys/client`  | browsers  | A client for those endpoints, and the browser's side of a ceremony  |
| `@ionaru/passkeys/api`     | both      | Error tags with their HTTP status, limits and the types of messages |
| `@ionaru/passkeys/testing` | tests     | A software authenticator with real keys and signatures              |

## Server

An example for a site where usernames are unique. `store`, `database` and `Session` stand for your own code.

```ts
import {
  createMemoryChallengeStore,
  createPasskeyRoutes,
  PasskeyAlreadyRegistered,
} from '@ionaru/passkeys/server';

const routes = createPasskeyRoutes<Session>({
  rpId: 'example.com',
  rpName: 'Example',
  expectedOrigin: 'https://example.com',
  store, // your PasskeyStore, see below
  challenges: createMemoryChallengeStore(),
  // Look the session up again: it can have ended since the request came in.
  getSessionUserId: (session) => database.findSessionUserId(session.id),
  validateUsername: async (username) =>
    (await database.hasUsername(username)) ? 'Username is taken' : null,
  onRegistered: async ({ pendingUserId, username, ...credential }, session) => {
    // One transaction that only inserts: the account and its first passkey, or nothing.
    const outcome = await database.createAccount({ userId: pendingUserId, username, credential });
    if (outcome === 'username-taken') {
      return Response.json({ error: 'Username is taken' }, { status: 409 });
    }
    if (outcome === 'duplicate-passkey') {
      throw new PasskeyAlreadyRegistered();
    }
    session.renew(); // a new session ID, see below
    session.userId = pendingUserId;
    return Response.json({ userId: pendingUserId }, { status: 201 });
  },
  onAuthenticated: (userId, session) => {
    session.renew();
    session.userId = userId;
    return Response.json({ user: { userId } });
  },
});
```

Each route has a `method`, a `path` and a `handle(request, context)` that returns a `Response`. Mount them in your router,
after whatever loads the session and before anything that reads the request body. The context is yours: the hooks receive
what you pass to `handle`.

```ts
for (const { method, path, handle } of routes) {
  router.on(method, path, (request: Request, session: Session) => handle(request, session));
}
```

| Path                     | `GET`                                       | `POST`                                  |
| ------------------------ | ------------------------------------------- | --------------------------------------- |
| `/api/auth/register`     | starts a sign-up, with `?username=`         | finishes it and calls `onRegistered`    |
| `/api/auth/authenticate` | starts a sign-in                            | finishes it and calls `onAuthenticated` |
| `/api/auth/add-passkey`  | starts adding a passkey to a signed-in user | finishes it and stores the passkey      |

`GET` answers `{ challengeId, options }`. `POST` takes `{ challengeId, credential }`, and `username` as well for a sign-up, where
`credential` is what the browser returned. The browser client expects your hooks to answer with JSON: `{ userId }` from
`onRegistered` and `{ user }` from `onAuthenticated`.

`basePath` and `paths` change the paths. Give the browser client the same values.

In development, use `rpId: 'localhost'` and an origin such as `http://localhost:8000`. Browsers refuse passkeys on an IP
address.

### Storage

Implement `PasskeyStore` on your database. Two methods carry the security of the whole and must be atomic:

- `createPasskey` answers `'created'`, or `'duplicate'` when **any** user already has that credential ID. It never overwrites:
  the browser chooses the ID, so overwriting would give someone else's account away. Use an insert on a unique column.
  `onRegistered` stores the first passkey itself, under the same rule.
- `updateCounter(userId, credentialId, expected, next)` writes only while the stored counter still is `expected`, and
  answers whether a passkey of that user matched. Compare the ID with its exact case.

A sign-up starts with a random `pendingUserId`, which you can use as the ID of the new user. Store the passkey's `userHandle`
as well: a sign-in compares it with the one the passkey answers with, and skips that check when nothing is stored.

`createMemoryChallengeStore` works for a server that runs as one process. With more than one, implement `ChallengeStore`
on something they share. `takeChallenge` must return an entry and remove it in one atomic step, so that no challenge works
twice. A ceremony that is never finished leaves its entry behind, so delete entries after their `expiresAt`.

### What to know before you go live

- **Renew the session ID** when someone signs up or signs in. Otherwise an attacker who planted a session ID in the
  visitor's browser shares their session.
- **Usernames are not checked for being free.** The client chooses the name.
  - When names must be unique, refuse a taken one in `validateUsername`. It runs before the prompt, so no unusable passkey
    stays on the device. Let a unique column refuse it as well, for two sign-ups at the same moment.
  - Never look an account up by that name in `onRegistered`: anyone could add their passkey to it.
  - Anyone can start a sign-up, also someone who is signed in. To refuse that, return a text from
    `validateUsername(username, context)` when the context has a user.
  - Only blank names and the length are checked. When names are shown to others, refuse invisible characters yourself. When
    names must be unique, compare them in a normalised form.
- **List your origins.** `expectedOrigin` takes one origin, a list, or a function. The function must not return anything it
  read from the request, because the caller controls that. Use the request only to choose from a fixed list.
- **Finish requests must be `application/json`** and at most 64 KB. A form on another site cannot send that, which keeps
  others from signing your visitor in to their account.
- **User verification is required** by default: a fingerprint, face or PIN. Set `userVerification: 'preferred'` to also accept
  devices without it, and read `userVerified` in the hooks.
- **Iframes on other sites are refused**, unless you set `expectedTopOrigin`.
- **Limit the request rate** of the endpoints that start a ceremony. Each start stores a challenge.
- **Protect adding a passkey.** A new passkey gives lasting access to the account, so consider asking for a recent sign-in.

### Errors

A failed ceremony answers with `{ _tag, error }`. Branch on `_tag`, never on the text. The detail goes to `onError`. By default
that logs server faults in full, and a refused ceremony in one line when it has a cause or the challenge belongs to another
user.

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

### Without the HTTP endpoints

`createPasskeyCeremonies` has the same ceremonies as functions, for an RPC server or your own endpoints. Two things are then up
to you:

- A challenge is not tied to the browser that started it. An endpoint that finishes a ceremony must refuse every media type
  but `application/json`, or check the `Origin` header.
- Check a username before `beginRegistration`: a blank one throws a `TypeError`, and its length is not limited there.

Below that, `verifyRegistration`, `verifyAuthentication` and `checkChallenge` have no storage at all. With those you also have to
take each challenge only once, refuse a credential ID that any user already has, and update the counter only while it still
has the value you verified against. A client can choose the challenge ID and part of an error's text: check the ID with
`isChallengeId` before you look it up, and write a reason to the log with `describeErrorForLog`.

## Browser

```ts
import { createPasskeyClient, PasskeyFailure, toPasskeyFailure } from '@ionaru/passkeys/client';

const passkeys = createPasskeyClient();

try {
  await passkeys.register('ada'); // a new account with its first passkey
  await passkeys.login(); // the browser shows the visitor's passkeys
  await passkeys.addPasskey(); // one more for the signed-in user
} catch (error) {
  if (toPasskeyFailure(error) === PasskeyFailure.Cancelled) {
    // The visitor closed the prompt.
  }
}
```

An answer from the server that is not OK rejects with `PasskeyRequestError`, which has the `status` and the `_tag`. A failed
prompt rejects with the browser's own error, and `toPasskeyFailure` turns that into one of five causes. A browser without
passkeys rejects as `unsupported` before anything is sent. The client only
calls endpoints on the page's own origin. For another origin, or with your own transport, use `createPasskey` and
`usePasskey`: they run the prompt and never reject.

## Tests

```ts
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';

const authenticator = createSoftAuthenticator({
  origin: 'https://example.com',
  rpId: 'example.com',
});
const { credential, response } = await authenticator.register(registrationOptions);
const signIn = await authenticator.authenticate(authenticationOptions, credential);
```

Send `response`, or `signIn`, as the `credential` of the `POST` body. Keep `credential` for later sign-ins.

It creates real keys and real signatures, so your tests can go through the whole server. It does not apply the rules of a
browser: it ignores `excludeCredentials`, for example, and does not check that the origin fits the `rpId`. Its keys are not
protected, so use it in tests only.

## License

MIT
