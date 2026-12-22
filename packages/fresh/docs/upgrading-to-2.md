# Upgrading to 2.0

2.0 is built on [`@ionaru/passkeys`](https://jsr.io/@ionaru/passkeys). The storage changed, some settings are stricter and
`expectedOrigin` is required. The imports are still `/server` and `/client`.

Upgrade from 1.1.0. If you are on 1.0.0 or an older prerelease, know that those have known security problems:
[GHSA-mjc9-92hv-w66j](https://github.com/Ionaru/fresh-passkeys/security/advisories/GHSA-mjc9-92hv-w66j),
[GHSA-j54w-fw6r-mcf4](https://github.com/Ionaru/fresh-passkeys/security/advisories/GHSA-j54w-fw6r-mcf4) and
[GHSA-c5g5-v67x-v27x](https://github.com/Ionaru/fresh-passkeys/security/advisories/GHSA-c5g5-v67x-v27x). 1.1.0 and
2.0 have the fixes. If your store could overwrite a passkey, follow the first advisory and check for replaced passkeys.

## What happens to your users

- **Existing passkeys keep working.** Keep the same `rpId`. A stored passkey without a user handle is fine.
- **Sign-ins and sign-ups in progress during the deploy fail once** with 400 `Invalid challenge`. The old challenge is
  unknown to the new version. The user clicks again.
- **Pages that are still open keep working.** The endpoints and bodies are the same.
- **Do not let both versions run at once.** Their challenges and stores do not match.

## Checklist

1. Install it: `deno add jsr:@ionaru/fresh-passkeys@^2.0.0`.
2. [Add `expectedOrigin`](#expectedorigin-is-required).
3. [Change your store](#the-store), and [move your data](#your-data).
4. [Check the result of `createPasskey` in `onRegistered`](#onregistered-must-check-createpasskey).
5. Read [the other changes](#other-changes) and see which apply.

## `expectedOrigin` is required

- **Changed:** 1.x used `https://<rpId>`, or the request's origin on `localhost`. 2.0 has no default.
- **Affects:** everyone who did not set it.
- **Do:** set the origin of your site. In development too.

```ts
// Before
passkeyAuth(app, { rpId: 'example.com', rpName: 'Example' /* ... */ });
```

```ts
// After
passkeyAuth(app, {
  rpId: 'example.com',
  rpName: 'Example',
  expectedOrigin: 'https://example.com',
  // ...
});
```

## The store

### Challenges have their own interface

- **Changed:** `saveChallenge` and `takeChallenge` left `PasskeyStore` for `ChallengeStore`, and `challenges` is a new
  required option. `ChallengeEntry` has new fields: `purpose` and `userId` replace `pendingUserId` and `addPasskeyUserId`.
- **Affects:** every store.
- **Do:** pass `challenges`. It may be your old store object, or `createMemoryChallengeStore()` for one process. Save all
  fields of the entry: a store with fixed columns needs a migration, or every ceremony fails with 400. `takeChallenge` no
  longer has to check expiry.

### `createPasskey` answers, and does not throw

- **Changed:** it answers `'created'` or `'duplicate'`. 1.x returned nothing and threw on a duplicate.
- **Affects:** every store.
- **Do:** return the answer from one atomic insert. A method that still returns nothing stores the passkey and then
  answers 500.

### `setCounter` is now `updateCounter`

- **Changed:** `updateCounter(userId, credentialId, expected, next)` writes only while that user's passkey has the counter
  `expected`, and answers `true` or `false`. Anything else is a 500.
- **Affects:** every store.
- **Do:** compare the user ID and the counter, and write, in one atomic step. Answer `true` when the passkey matched, also
  when `next` equals `expected`.

### `hasAnyPasskeys` is optional

- **Changed:** you may leave it out. Then a sign-in on an empty site shows the prompt.
- **Affects:** nobody has to change anything.

### Before and after

```ts
// Before (1.x)
import type { ChallengeEntry, PasskeyStore, StoredPasskey } from '@ionaru/fresh-passkeys/server';

export class Store implements PasskeyStore {
  private readonly pending = new Map<string, ChallengeEntry>();
  private readonly passkeys = new Map<string, StoredPasskey>();
  private readonly usernames = new Map<string, string>();

  saveChallenge(challengeId: string, entry: ChallengeEntry): void {
    this.pending.set(challengeId, entry);
  }

  takeChallenge(challengeId: string): ChallengeEntry | null {
    const entry = this.pending.get(challengeId);
    this.pending.delete(challengeId);
    return entry && entry.expiresAt >= Date.now() ? entry : null;
  }

  findPasskey(credentialId: string): StoredPasskey | null {
    return this.passkeys.get(credentialId) ?? null;
  }

  listPasskeys(userId: string): StoredPasskey[] {
    return [...this.passkeys.values()].filter((passkey) => passkey.userId === userId);
  }

  createPasskey(passkey: StoredPasskey): void {
    if (this.passkeys.has(passkey.credentialId)) {
      throw new Error('Duplicate credential ID');
    }
    this.passkeys.set(passkey.credentialId, passkey);
  }

  setCounter(credentialId: string, counter: number): void {
    const passkey = this.passkeys.get(credentialId);
    if (passkey) {
      passkey.counter = counter;
    }
  }

  hasAnyPasskeys(): boolean {
    return this.passkeys.size > 0;
  }

  findUsername(userId: string): string | null {
    return this.usernames.get(userId) ?? null;
  }
}
```

```ts
// After (2.0)
import type {
  CreatePasskeyResult,
  NewPasskey,
  PasskeyStore,
  StoredPasskey,
} from '@ionaru/fresh-passkeys/server';

export class Store implements PasskeyStore {
  private readonly passkeys = new Map<string, StoredPasskey>();
  private readonly usernames = new Map<string, string>();

  findPasskey(credentialId: string): StoredPasskey | null {
    return this.passkeys.get(credentialId) ?? null;
  }

  listPasskeys(userId: string): StoredPasskey[] {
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

  hasAnyPasskeys(): boolean {
    return this.passkeys.size > 0;
  }

  findUsername(userId: string): string | null {
    return this.usernames.get(userId) ?? null;
  }
}
```

```ts
// After (2.0): challenges
import { createMemoryChallengeStore } from '@ionaru/fresh-passkeys/server';

const challenges = createMemoryChallengeStore();
```

Complete Deno KV and Drizzle stores are in [storage-port.md](./storage-port.md).

## Your data

### `transports` is an array

- **Changed:** 1.x stored and read a JSON text such as `'["internal"]'`. 2.0 gives an array, `['internal']`, to
  `createPasskey` and `onRegistered`, and expects an array from `findPasskey` and `listPasskeys`.
- **Affects:** stores that keep the text. A text that comes back is ignored without an error: sign-in works, but the
  browser gets no transports.
- **Do:** keep the text column, call `JSON.stringify` when you write, also in `onRegistered`, and `JSON.parse` when you
  read. Old values then work as they are. Or change to a JSON or array column and convert the old values.

### `counter` must be a number

- **Changed:** a counter that is not a number is a 500.
- **Affects:** SQL drivers that give a `BIGINT` as a string.
- **Do:** convert it in your store.

### Store the user handle

- **Changed:** `NewPasskey` has `userHandle`, and a sign-in compares it with the one the passkey sends.
- **Affects:** everyone, but it is optional.
- **Do:** add a nullable field. Leave it empty for old rows, and **never fill it from your user ID**: the handle of an old
  passkey can differ, and that user could not sign in any more.

### `pendingUserId`

- **Changed:** it is still a random ID in `verified.pendingUserId`, and it is the user handle of the first passkey. The
  user handle of a later passkey is your user ID, which must be at most 64 bytes.
- **Affects:** apps with their own user IDs.
- **Do:** prefer `pendingUserId` as the ID of a new account, so that all passkeys of a user share one handle. Never put an
  email address or another personal detail in a user ID.

### Deno KV

The `["passkey", ...]`, `["passkey_by_user", ...]` and `["username", ...]` keys of the 1.x example work with the new one.
The new example also keeps one key per username. **Without the step below, every existing username counts as free, and
someone else can register it.**

Run this script once, after the old version has stopped and before the new one starts. For the types, see
[Deno KV](./storage-port.md#deno-kv).

```ts
// migrate_kv.ts
// The argument says which database to open: the one that your app uses.
const kv = await Deno.openKv(Deno.args[0]);
let found = 0;

// Reserve the existing names.
for await (const entry of kv.list<string>({ prefix: ['username'] })) {
  found += 1;
  const userId = String(entry.key[1]);
  const name = entry.value.normalize('NFKC').toLowerCase();
  if (new TextEncoder().encode(name).length > 2000) {
    // Too long for a KV key. Version 2 refuses such a name anyway.
    console.warn(`Skipped the name of ${userId}: it is too long`);
    continue;
  }
  const key = ['user_by_name', name];
  const owner = await kv.get<string>(key);
  if (owner.value === null) {
    await kv.atomic().check(owner).set(key, userId).commit();
  } else if (owner.value !== userId) {
    console.warn(`Two users are called ${entry.value}: ${owner.value} and ${userId}`);
  }
}

// Turn the transports into arrays.
for await (const entry of kv.list<{ transports: unknown }>({ prefix: ['passkey'] })) {
  const { transports } = entry.value;
  if (typeof transports === 'string') {
    const passkey = { ...entry.value, transports: JSON.parse(transports) };
    await kv.atomic().check(entry).set(entry.key, passkey).commit();
  }
}

console.log(`Checked ${found} usernames.`);
kv.close();
```

Put the script in your project folder and run it there:

```sh
deno run -A --unstable-kv migrate_kv.ts [path or URL]
```

- Without an argument it opens the default database of this project, on the machine where you run it. That is right only
  when your app calls `Deno.openKv()` without an argument and runs on this machine.
- When your app passes a path or URL to `Deno.openKv`, pass the same one.
- For Deno Deploy, pass `https://api.deno.com/v2/databases/<database-id>/connect` and set `DENO_KV_ACCESS_TOKEN` to an
  access token, see [the Deno documentation](https://docs.deno.com/deploy/reference/deno_kv/).

`Checked 0 usernames.` on a site with users means that you opened the wrong database.

### Drizzle (PostgreSQL)

From the 1.x example to the new one. Run it when the old version has stopped, as one transaction. Names that differ only
in case make the unique constraint fail, and then nothing changes. Find those first and rename them:

```sql
SELECT lower(normalize(username, NFKC)), array_agg(user_id)
FROM usernames GROUP BY 1 HAVING count(*) > 1;
```

```sql
BEGIN;

ALTER TABLE passkeys ALTER COLUMN transports TYPE jsonb USING transports::jsonb;
ALTER TABLE passkeys ADD COLUMN user_handle text;

ALTER TABLE usernames ADD COLUMN username_key text;
UPDATE usernames SET username_key = lower(normalize(username, NFKC));
ALTER TABLE usernames ALTER COLUMN username_key SET NOT NULL;
ALTER TABLE usernames ADD CONSTRAINT usernames_username_key_unique UNIQUE (username_key);

CREATE TABLE passkey_challenges (
  challenge_id text PRIMARY KEY,
  entry jsonb NOT NULL,
  expires_at bigint NOT NULL
);
DROP TABLE challenges;

COMMIT;
```

If you have names with other letters than a to z, fill `username_key` from JavaScript instead, with
`username.normalize('NFKC').toLowerCase()`. PostgreSQL can turn those letters into something else than the store does, and
then a taken name counts as free.

## `onRegistered` must check `createPasskey`

- **Changed:** `createPasskey` no longer throws on a duplicate.
- **Affects:** every `onRegistered`. One that ignores the answer creates an account without a passkey.
- **Do:** roll back the account on `'duplicate'`, start no session and throw `PasskeyAlreadyRegistered`.

```ts
// Before
await store.createPasskey(passkey); // threw on a duplicate
```

```ts
// After, inside the transaction that creates the account
if ((await store.createPasskey(passkey)) === 'duplicate') {
  throw new PasskeyAlreadyRegistered(); // rolls back, answers 409
}
```

With the example stores, call `createAccount(username, passkey)` instead of `createPasskey` and `saveUsername`. It stores
the account, the name and the passkey together, and refuses a taken name. Call `hasUsername` in `validateUsername`. See
[Accounts and usernames](./storage-port.md#accounts-and-usernames).

## Other changes

| Changed                                                                                                                 | Affects                                                                                 | Do                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| The browser is asked to require user verification.                                                                      | Users of authenticators without a PIN or biometrics: they fail in the browser.          | Set `userVerification: 'preferred'` only if you ask for a second factor.                  |
| Ceremonies in an iframe of another site are refused.                                                                    | Sites that are embedded.                                                                | Set `expectedTopOrigin`.                                                                  |
| `validateUsername` gets the name without surrounding spaces, and the state. It may be async.                            | Rules that count spaces.                                                                | Check your rules. When names must be unique, refuse taken ones here.                      |
| Usernames are limited to 256 characters.                                                                                | Longer names.                                                                           | Nothing to do, usually.                                                                   |
| `basePath` starts with one slash or is empty. Every entry of `paths` starts with a slash. Both are written as in a URL. | A full URL, a relative path, or a path with characters such as `é`, also in the client. | Use a path such as `/caf%C3%A9`: `passkeyAuth` and `createPasskeyClient` throw otherwise. |
| An IP address as `rpId` is refused.                                                                                     | Such a setup never worked in browsers.                                                  | Use a host name.                                                                          |
| A `POST` must be `application/json` (415) and at most 65536 bytes (413).                                                | Your own clients.                                                                       | Send that header. The bundled client does.                                                |
| Binary fields of a response must be base64url without padding.                                                          | Your own clients.                                                                       | Encode them that way.                                                                     |
| A bad result of an `expectedOrigin` function is a 500.                                                                  | Functions that can return nothing or a bad origin.                                      | Always return valid origins.                                                              |
| The default log lines start with `passkeys: <status> <tag>`, not `fresh-passkeys:`.                                     | Log filters and alerts.                                                                 | Update them.                                                                              |
| `onError` receives a `PasskeyError` with `_tag`, not a `CeremonyError`.                                                 | An `onError` that looks at the name or message.                                         | Branch on `_tag`.                                                                         |

## New

You do not have to use these.

- `PasskeyRequestError`, `toPasskeyFailure` and `passkeysSupported` in the client. Use `toPasskeyFailure` for a closed
  prompt instead of a `WebAuthnError` code.
- Every store method and hook may be async, `getSessionUserId` too.
- `onAuthenticated` gets a third argument with `userVerified` and `backedUp`.
- A failed ceremony answers with a `_tag`.
