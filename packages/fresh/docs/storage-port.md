# Storage

You implement two interfaces on your own database, whichever that is. One object may implement both. There are examples for
[Deno KV](#deno-kv) and [Drizzle](#drizzle-postgresql).

```ts
import type { ChallengeStore, PasskeyStore } from '@ionaru/fresh-passkeys/server';
```

Every method may return a value or a promise.

## `PasskeyStore`

| Method                                                | Returns                      | What it must do                               |
| ----------------------------------------------------- | ---------------------------- | --------------------------------------------- |
| `findPasskey(credentialId)`                           | `StoredPasskey \| null`      | The passkey with this exact ID, of any user   |
| `listPasskeys(userId)`                                | `readonly StoredPasskey[]`   | All passkeys of one user                      |
| `createPasskey(passkey)`                              | `'created'` or `'duplicate'` | Insert, never overwrite                       |
| `updateCounter(userId, credentialId, expected, next)` | `boolean`                    | Set the counter only while it is `expected`   |
| `findUsername(userId)`                                | `string \| null`             | The name to show when the user adds a passkey |
| `hasAnyPasskeys()` (optional)                         | `boolean`                    | Whether any passkey exists                    |

### `findPasskey`

Compare the ID with its exact case. Read the latest data: a stale replica can let a duplicate through or refuse a valid
sign-in.

### `listPasskeys`

The browser uses the IDs and transports to refuse an authenticator that already has a passkey of this account.

### `createPasskey`

Answer `'duplicate'`, and change nothing, when **any** user has this credential ID. It must be one atomic step, such as an
insert on a unique column. The client chooses the ID, so an overwrite would give someone else's account away.

The package calls it for an added passkey. For a sign-up, **you** store the passkey in `onRegistered`, under the same
rule.

### `updateCounter`

Write `next` only if this user's passkey still has the counter `expected`, in one atomic step. Without that, two requests
with the same signature could both pass, and a cloned authenticator would go unnoticed.

Compare the user ID as well. Between the lookup and this call, the passkey can have been removed and its ID registered to
another account.

Answer `true` when a passkey matched, also when `next` equals `expected`: synced passkeys always report 0, and a counter
of 0 stays valid at 0. Some databases count changed rows only and would answer `false` then. `false` refuses the sign-in.
Anything that is not a boolean is a 500.

Do not answer `true` for a changed counter that you did not write. That causes no error, but cloned authenticators are then
no longer detected.

### `findUsername`

`null` for a user that does not exist. Adding a passkey is then a 500.

### `hasAnyPasskeys`

With it, a sign-in on an empty site answers 404 `No passkeys registered` instead of showing a prompt that cannot work.
It runs at the start of every sign-in, so keep it cheap.

### The data

`createPasskey` receives a `NewPasskey`. Keep at least the fields of `StoredPasskey`:

| Field          | Type                        | Note                                                                                             |
| -------------- | --------------------------- | ------------------------------------------------------------------------------------------------ |
| `userId`       | `string`                    | 1 to 64 bytes. It becomes the user handle, so no personal details.                               |
| `credentialId` | `string`                    | base64url, up to 1364 characters, case-sensitive                                                 |
| `publicKey`    | `string`                    | COSE key, base64url                                                                              |
| `counter`      | `number`                    | Unsigned 32-bit: too large for a signed 32-bit column. Must come back as a number, not a string. |
| `transports`   | `readonly string[] \| null` | An array, not a JSON text. Null when unknown.                                                    |
| `userHandle`   | `string \| null`, optional  | A sign-in compares it with the handle of the passkey. Null or absent skips that check.           |

`NewPasskey` also has `backedUp` and `userVerified`, which you may keep.

## `ChallengeStore`

| Method                              | Returns                  | What it must do                    |
| ----------------------------------- | ------------------------ | ---------------------------------- |
| `saveChallenge(challengeId, entry)` | nothing                  | Keep the entry until it expires    |
| `takeChallenge(challengeId)`        | `ChallengeEntry \| null` | Remove the entry **and** return it |

`takeChallenge` must be one atomic step. Otherwise two requests can use the same challenge, and a captured answer can be
replayed. The package checks expiry itself, so returning an old entry is harmless.

A ceremony that is never finished leaves its entry behind. Delete entries after `expiresAt`, with a time to live or a
periodic clean-up.

The ID comes from the client. The package only passes on UUIDs, but give challenges a table or key prefix of their own,
so that an ID can never name something else.

A `ChallengeEntry` is plain JSON. Save and return all of it:

```ts
type ChallengeEntry =
  | {
      purpose: 'register';
      challenge: string;
      expiresAt: number; // epoch milliseconds, a number
      userId: string; // the pendingUserId
      username: string;
    }
  | { purpose: 'add'; challenge: string; expiresAt: number; userId: string }
  | { purpose: 'authenticate'; challenge: string; expiresAt: number };
```

For one server process, `createMemoryChallengeStore()` does all of this.

## Accounts and usernames

The interfaces have no method that creates an account: that is your own code in `onRegistered`. Both examples add:

- `createAccount(username, passkey)`: the user, the name and the first passkey in one transaction. It answers
  `'username-taken'`, or throws `PasskeyAlreadyRegistered` for a known credential ID.
- `hasUsername(username)`: for `validateUsername`.

In the examples, names are unique without regard to case. When two accounts may have the same name in your app, leave out
`hasUsername` and the unique key. Otherwise, use both methods like this:

```ts
passkeyAuth(app, {
  rpId: 'example.com',
  rpName: 'Example',
  expectedOrigin: 'https://example.com',
  store,
  challenges: store,
  validateUsername: async (username) => {
    if (!/^[a-z0-9_.-]{3,32}$/i.test(username)) {
      return 'Use 3 to 32 letters, digits, dots, dashes or underscores';
    }
    return (await store.hasUsername(username)) ? 'Username is taken' : null;
  },
  getSessionUserId: (state) => sessionUserId(state.sessionId),
  onRegistered: async ({ pendingUserId, username, ...credential }, state) => {
    const passkey = { userId: pendingUserId, ...credential };
    if ((await store.createAccount(username, passkey)) === 'username-taken') {
      return Response.json({ error: 'Username is taken' }, { status: 409 });
    }
    return Response.json(
      { userId: pendingUserId },
      { status: 201, headers: startSession(state.sessionId, pendingUserId) },
    );
  },
  onAuthenticated: (userId, state) =>
    Response.json({ user: { userId } }, { headers: startSession(state.sessionId, userId) }),
});
```

`sessionUserId`, `startSession` and `state` come from [getting-started.md](./getting-started.md#3-sessions).

## Deno KV

```ts
// kv_store.ts
import { PasskeyAlreadyRegistered } from '@ionaru/fresh-passkeys/server';
import type {
  ChallengeEntry,
  ChallengeStore,
  CreatePasskeyResult,
  NewPasskey,
  PasskeyStore,
} from '@ionaru/fresh-passkeys/server';

function usernameKey(username: string): string {
  return username.normalize('NFKC').toLowerCase();
}

export class KvStore implements PasskeyStore, ChallengeStore {
  private readonly kv: Deno.Kv;

  constructor(kv: Deno.Kv) {
    this.kv = kv;
  }

  async findPasskey(credentialId: string): Promise<NewPasskey | null> {
    const found = await this.kv.get<NewPasskey>(['passkey', credentialId]);
    return found.value;
  }

  async listPasskeys(userId: string): Promise<NewPasskey[]> {
    const passkeys: NewPasskey[] = [];
    for await (const entry of this.kv.list({ prefix: ['passkey_by_user', userId] })) {
      const passkey = await this.findPasskey(String(entry.key[2]));
      if (passkey?.userId === userId) {
        passkeys.push(passkey);
      }
    }
    return passkeys;
  }

  async createPasskey(passkey: NewPasskey): Promise<CreatePasskeyResult> {
    const passkeyKey = ['passkey', passkey.credentialId];
    const result = await this.kv
      .atomic()
      .check({ key: passkeyKey, versionstamp: null }) // never overwrite
      .set(passkeyKey, passkey)
      .set(['passkey_by_user', passkey.userId, passkey.credentialId], passkey.credentialId)
      .commit();
    return result.ok ? 'created' : 'duplicate';
  }

  async updateCounter(
    userId: string,
    credentialId: string,
    expected: number,
    next: number,
  ): Promise<boolean> {
    const key = ['passkey', credentialId];
    const found = await this.kv.get<NewPasskey>(key);
    if (found.value?.userId !== userId || found.value.counter !== expected) {
      return false;
    }
    if (next === expected) {
      return true;
    }
    // Fails when the record changed after it was read.
    const result = await this.kv
      .atomic()
      .check(found)
      .set(key, { ...found.value, counter: next })
      .commit();
    return result.ok;
  }

  async findUsername(userId: string): Promise<string | null> {
    const found = await this.kv.get<string>(['username', userId]);
    return found.value;
  }

  async hasAnyPasskeys(): Promise<boolean> {
    for await (const _entry of this.kv.list({ prefix: ['passkey'] }, { limit: 1 })) {
      return true;
    }
    return false;
  }

  async saveChallenge(challengeId: string, entry: ChallengeEntry): Promise<void> {
    // KV removes the entry itself after this time.
    const expireIn = Math.max(1, entry.expiresAt - Date.now());
    await this.kv.set(['challenge', challengeId], entry, { expireIn });
  }

  async takeChallenge(challengeId: string): Promise<ChallengeEntry | null> {
    const key = ['challenge', challengeId];
    const found = await this.kv.get<ChallengeEntry>(key);
    if (found.value === null) {
      return null;
    }
    // Only one of two parallel requests can delete the version that both have read.
    const result = await this.kv.atomic().check(found).delete(key).commit();
    return result.ok ? found.value : null;
  }

  async hasUsername(username: string): Promise<boolean> {
    const found = await this.kv.get(['user_by_name', usernameKey(username)]);
    return found.value !== null;
  }

  async createAccount(
    username: string,
    passkey: NewPasskey,
  ): Promise<'created' | 'username-taken'> {
    const nameKey = ['user_by_name', usernameKey(username)];
    const passkeyKey = ['passkey', passkey.credentialId];
    const result = await this.kv
      .atomic()
      .check({ key: nameKey, versionstamp: null }, { key: passkeyKey, versionstamp: null })
      .set(nameKey, passkey.userId)
      .set(['username', passkey.userId], username)
      .set(passkeyKey, passkey)
      .set(['passkey_by_user', passkey.userId, passkey.credentialId], passkey.credentialId)
      .commit();
    if (result.ok) {
      return 'created';
    }
    if (await this.findPasskey(passkey.credentialId)) {
      throw new PasskeyAlreadyRegistered();
    }
    return 'username-taken';
  }
}
```

```ts
const store = new KvStore(await Deno.openKv());
```

Deno KV is unstable: set `"unstable": ["kv"]` in `deno.json`, or run with `--unstable-kv`. A Fresh project also needs
`"deno.unstable"` in `compilerOptions.lib` in `deno.json`, for the types. Without it, `deno check` does not know
`Deno.Kv`.

## Drizzle (PostgreSQL)

```ts
// schema.ts
import { bigint, jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import type { ChallengeEntry } from '@ionaru/fresh-passkeys/server';

export const usernames = pgTable('usernames', {
  userId: text('user_id').primaryKey(),
  username: text('username').notNull(),
  usernameKey: text('username_key').notNull().unique(),
});

export const passkeys = pgTable('passkeys', {
  credentialId: text('credential_id').primaryKey(),
  userId: text('user_id').notNull(),
  publicKey: text('public_key').notNull(),
  counter: bigint('counter', { mode: 'number' }).notNull(),
  transports: jsonb('transports').$type<readonly string[]>(),
  userHandle: text('user_handle'),
});

export const challenges = pgTable('passkey_challenges', {
  challengeId: text('challenge_id').primaryKey(),
  entry: jsonb('entry').$type<ChallengeEntry>().notNull(),
  expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
});
```

```ts
// drizzle_store.ts
import { and, eq, lt } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { PasskeyAlreadyRegistered } from '@ionaru/fresh-passkeys/server';
import type {
  ChallengeEntry,
  ChallengeStore,
  CreatePasskeyResult,
  NewPasskey,
  PasskeyStore,
  StoredPasskey,
} from '@ionaru/fresh-passkeys/server';

import { challenges, passkeys, usernames } from './schema.ts';

function usernameKey(username: string): string {
  return username.normalize('NFKC').toLowerCase();
}

function toRow(passkey: NewPasskey): typeof passkeys.$inferInsert {
  const { credentialId, userId, publicKey, counter, transports, userHandle } = passkey;
  return { credentialId, userId, publicKey, counter, transports, userHandle };
}

export class DrizzleStore implements PasskeyStore, ChallengeStore {
  private readonly database: PostgresJsDatabase;

  constructor(database: PostgresJsDatabase) {
    this.database = database;
  }

  async findPasskey(credentialId: string): Promise<StoredPasskey | null> {
    const [row] = await this.database
      .select()
      .from(passkeys)
      .where(eq(passkeys.credentialId, credentialId));
    return row ?? null;
  }

  async listPasskeys(userId: string): Promise<StoredPasskey[]> {
    return await this.database.select().from(passkeys).where(eq(passkeys.userId, userId));
  }

  async createPasskey(passkey: NewPasskey): Promise<CreatePasskeyResult> {
    const inserted = await this.database
      .insert(passkeys)
      .values(toRow(passkey))
      .onConflictDoNothing({ target: passkeys.credentialId }) // never overwrite
      .returning();
    return inserted.length === 1 ? 'created' : 'duplicate';
  }

  async updateCounter(
    userId: string,
    credentialId: string,
    expected: number,
    next: number,
  ): Promise<boolean> {
    const updated = await this.database
      .update(passkeys)
      .set({ counter: next })
      .where(
        and(
          eq(passkeys.userId, userId),
          eq(passkeys.credentialId, credentialId),
          eq(passkeys.counter, expected),
        ),
      )
      .returning();
    return updated.length === 1;
  }

  async findUsername(userId: string): Promise<string | null> {
    const [row] = await this.database.select().from(usernames).where(eq(usernames.userId, userId));
    return row?.username ?? null;
  }

  async hasAnyPasskeys(): Promise<boolean> {
    const [row] = await this.database.select().from(passkeys).limit(1);
    return row !== undefined;
  }

  async saveChallenge(challengeId: string, entry: ChallengeEntry): Promise<void> {
    await this.database
      .insert(challenges)
      .values({ challengeId, entry, expiresAt: entry.expiresAt });
  }

  async takeChallenge(challengeId: string): Promise<ChallengeEntry | null> {
    // Delete and read in one statement: only one request gets the row.
    const [row] = await this.database
      .delete(challenges)
      .where(eq(challenges.challengeId, challengeId))
      .returning();
    return row?.entry ?? null;
  }

  /** Call this regularly, for example every few minutes. */
  async deleteExpiredChallenges(): Promise<void> {
    await this.database.delete(challenges).where(lt(challenges.expiresAt, Date.now()));
  }

  async hasUsername(username: string): Promise<boolean> {
    const [row] = await this.database
      .select()
      .from(usernames)
      .where(eq(usernames.usernameKey, usernameKey(username)));
    return row !== undefined;
  }

  async createAccount(
    username: string,
    passkey: NewPasskey,
  ): Promise<'created' | 'username-taken'> {
    return await this.database.transaction(async (transaction) => {
      const users = await transaction
        .insert(usernames)
        .values({ userId: passkey.userId, username, usernameKey: usernameKey(username) })
        .onConflictDoNothing()
        .returning();
      if (users.length === 0) {
        return 'username-taken';
      }
      const inserted = await transaction
        .insert(passkeys)
        .values(toRow(passkey))
        .onConflictDoNothing({ target: passkeys.credentialId })
        .returning();
      if (inserted.length === 0) {
        // Also rolls back the user above.
        throw new PasskeyAlreadyRegistered();
      }
      return 'created';
    });
  }
}
```

```ts
// main.ts
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import { DrizzleStore } from './drizzle_store.ts';

const store = new DrizzleStore(drizzle(postgres(Deno.env.get('DATABASE_URL') ?? '')));
setInterval(() => store.deleteExpiredChallenges().catch(console.error), 5 * 60 * 1000);
```

On MySQL, give the credential ID column a case-sensitive (binary) collation. Check also whether your driver counts matched
rows or only changed rows.

## Checklist for your own store

- [ ] `findPasskey` compares the exact case and reads the latest data.
- [ ] `createPasskey` is one atomic insert and never overwrites.
- [ ] `updateCounter` compares the user ID and the counter and writes in one atomic step, and answers `true` for an unchanged counter.
- [ ] `counter` and `expiresAt` come back as numbers.
- [ ] `takeChallenge` removes and returns in one atomic step, and keeps all fields.
- [ ] Old challenges are deleted.
- [ ] The account and its first passkey are one transaction.
- [ ] When usernames must be unique, the database refuses a taken one.
