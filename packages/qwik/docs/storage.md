# Storage

You implement two interfaces on your own database, whichever that is. One object may implement both.

```ts
import type { ChallengeStore, PasskeyStore } from '@ionaru/qwik-passkeys/server';
```

Every method may return a value or a promise. The [example](#example-drizzle-and-postgresql) at the end implements both.

## `PasskeyStore`

| Method                                                | Returns                      | What it must do                               |
| ----------------------------------------------------- | ---------------------------- | --------------------------------------------- |
| `findPasskey(credentialId)`                           | `StoredPasskey \| null`      | The passkey with this exact ID, of any user   |
| `listPasskeys(userId)`                                | `readonly StoredPasskey[]`   | All passkeys of one user                      |
| `createPasskey(passkey)`                              | `'created'` or `'duplicate'` | Insert, never overwrite                       |
| `updateCounter(userId, credentialId, expected, next)` | `boolean`                    | Set the counter only while it is `expected`   |
| `findUsername(userId)`                                | `string \| null`             | The name to show when the user adds a passkey |
| `hasAnyPasskeys()` (optional)                         | `boolean`                    | Whether any passkey exists                    |

- **`findPasskey`** compares the ID with its exact case. Some databases need a binary collation for that. It reads the latest
  data: a replica that lags can let a duplicate through or refuse a valid sign-in.
- **`createPasskey`** is one atomic step, such as an insert on a unique column. It answers `'duplicate'`, and changes nothing,
  when **any** user has this credential ID. The browser chooses the ID, so an overwrite would give someone else's account
  away.
- **`updateCounter`** compares and writes in one atomic step, or two sign-ins could both use one counter. It also compares
  the user ID: the passkey can have moved to another account since `findPasskey` returned it. It answers `true` when a
  passkey matched, also when the counter stays the same: synced passkeys always report 0. Some databases count
  changed rows only and would answer `false` then, which refuses the sign-in.
- **`hasAnyPasskeys`** makes a sign-in on an empty site answer 404 instead of showing a prompt that cannot work. It runs at
  the start of every sign-in.

`createPasskey` receives a `NewPasskey`. Keep at least the fields of `StoredPasskey`:

| Field          | Type                        | Note                                                                                             |
| -------------- | --------------------------- | ------------------------------------------------------------------------------------------------ |
| `userId`       | `string`                    | 1 to 64 bytes. It becomes the user handle, so no personal details.                               |
| `credentialId` | `string`                    | base64url, up to 1364 characters, case-sensitive                                                 |
| `publicKey`    | `string`                    | COSE key, base64url                                                                              |
| `counter`      | `number`                    | Unsigned 32-bit: too large for a signed 32-bit column. Must come back as a number, not a string. |
| `transports`   | `readonly string[] \| null` | An array, not a JSON text. Null when unknown.                                                    |
| `userHandle`   | `string \| null`, optional  | A sign-in compares it with the handle of the passkey. Null or absent skips that check.           |

## `ChallengeStore`

| Method                              | Returns                  | What it must do                    |
| ----------------------------------- | ------------------------ | ---------------------------------- |
| `saveChallenge(challengeId, entry)` | nothing                  | Keep the entry until it expires    |
| `takeChallenge(challengeId)`        | `ChallengeEntry \| null` | Remove the entry **and** return it |

- **`takeChallenge`** is one atomic step, so that a challenge works only once. The package checks the expiry itself.
- A ceremony that is never finished leaves its entry behind. Delete entries after `expiresAt`.
- An entry is plain JSON. Save and return all of it, with `expiresAt` as a number.
- The ID comes from the client, so give challenges a table or key prefix of their own.

For one server process, `createMemoryChallengeStore()` does all of this. With more than one, a sign-in can start on one
process and finish on another, so they need a store that they share.

## Accounts

The interfaces have no method that creates an account: that is your own code in `onRegistered`.

- Store the account and its first passkey in one transaction, or neither.
- That passkey follows the rule of `createPasskey`. When its ID exists, roll back and throw `PasskeyAlreadyRegistered`,
  which answers 409.
- Start the session after the commit, never inside the transaction. A cookie that is set on `event.cookie` is sent even
  when the commit then fails, and the visitor would be signed in to an account that does not exist.
- When names must be unique, a unique column must refuse a taken one.

## Example: Drizzle and PostgreSQL

This replaces the memory store of the [README](../README.md). It has the same `createAccount` and `hasUsername`, and keeps
the challenges too.

```sh
npm install drizzle-orm postgres
```

### Tables

```ts
// src/server/schema.ts
import type { ChallengeEntry } from '@ionaru/qwik-passkeys/server';
import { bigint, index, jsonb, pgTable, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  userId: text('user_id').primaryKey(),
  username: text('username').notNull(),
  // The name in the form that is compared. Unique: two accounts cannot share a name.
  usernameKey: text('username_key').notNull().unique(),
});

export const passkeys = pgTable(
  'passkeys',
  {
    // Unique over all users. PostgreSQL compares `text` with its exact case, keep it that way.
    credentialId: text('credential_id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.userId, { onDelete: 'cascade' }),
    publicKey: text('public_key').notNull(),
    // An unsigned 32-bit number does not fit in `integer`. `number` mode, because a string is a 500.
    counter: bigint('counter', { mode: 'number' }).notNull(),
    transports: jsonb('transports').$type<readonly string[]>(),
    userHandle: text('user_handle'),
  },
  (table) => [index('passkeys_user_id').on(table.userId)],
);

export const challenges = pgTable(
  'passkey_challenges',
  {
    challengeId: text('challenge_id').primaryKey(),
    entry: jsonb('entry').$type<ChallengeEntry>().notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
  },
  (table) => [index('passkey_challenges_expires_at').on(table.expiresAt)],
);
```

Create the tables with your migration tool.

### The connection

```ts
// src/server/database.ts
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

// This connects at the first query, not at startup.
export const database = drizzle(postgres(process.env['DATABASE_URL'] ?? ''));
```

### The store

This file replaces `src/server/store.ts`.

```ts
// src/server/store.ts
import { PasskeyAlreadyRegistered } from '@ionaru/qwik-passkeys/server';
import type {
  ChallengeEntry,
  ChallengeStore,
  CreatePasskeyResult,
  NewPasskey,
  PasskeyStore,
  StoredPasskey,
} from '@ionaru/qwik-passkeys/server';
import { and, eq, lt } from 'drizzle-orm';

import { database } from './database';
import { challenges, passkeys, users } from './schema';

/** Names are compared in this form, so that "Ada" and "ada" are one name. */
function usernameKey(username: string): string {
  return username.normalize('NFKC').toLowerCase();
}

function toRow(passkey: NewPasskey): typeof passkeys.$inferInsert {
  const { credentialId, userId, publicKey, counter, transports, userHandle } = passkey;
  return { credentialId, userId, publicKey, counter, transports, userHandle };
}

class DrizzleStore implements PasskeyStore, ChallengeStore {
  async findPasskey(credentialId: string): Promise<StoredPasskey | null> {
    // Read from the primary: a replica that lags lets a duplicate through or refuses a valid sign-in.
    const [row] = await database
      .select()
      .from(passkeys)
      .where(eq(passkeys.credentialId, credentialId));
    return row ?? null;
  }

  async listPasskeys(userId: string): Promise<StoredPasskey[]> {
    return await database.select().from(passkeys).where(eq(passkeys.userId, userId));
  }

  async createPasskey(passkey: NewPasskey): Promise<CreatePasskeyResult> {
    // One statement, and never an overwrite: the browser chooses the ID, so that would give an account away.
    const inserted = await database
      .insert(passkeys)
      .values(toRow(passkey))
      .onConflictDoNothing({ target: passkeys.credentialId })
      .returning();
    return inserted.length === 1 ? 'created' : 'duplicate';
  }

  async updateCounter(
    userId: string,
    credentialId: string,
    expected: number,
    next: number,
  ): Promise<boolean> {
    // Compare and write in one statement, so that two sign-ins cannot both use one counter.
    const updated = await database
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
    const [row] = await database.select().from(users).where(eq(users.userId, userId));
    return row?.username ?? null;
  }

  async saveChallenge(challengeId: string, entry: ChallengeEntry): Promise<void> {
    // Ceremonies that are never finished leave a row behind.
    await database.delete(challenges).where(lt(challenges.expiresAt, Date.now()));
    await database.insert(challenges).values({ challengeId, entry, expiresAt: entry.expiresAt });
  }

  async takeChallenge(challengeId: string): Promise<ChallengeEntry | null> {
    // Delete and read in one statement: only one request gets the row, so a challenge works once.
    const [row] = await database
      .delete(challenges)
      .where(eq(challenges.challengeId, challengeId))
      .returning();
    return row?.entry ?? null;
  }

  async hasUsername(username: string): Promise<boolean> {
    const [row] = await database
      .select()
      .from(users)
      .where(eq(users.usernameKey, usernameKey(username)));
    return row !== undefined;
  }

  /** The account and its first passkey, or nothing. */
  async createAccount(
    username: string,
    passkey: NewPasskey,
  ): Promise<'created' | 'username-taken'> {
    // Query `transaction` only in here: a query on `database` is not part of the transaction.
    return await database.transaction(async (transaction) => {
      const insertedUsers = await transaction
        .insert(users)
        .values({ userId: passkey.userId, username, usernameKey: usernameKey(username) })
        .onConflictDoNothing({ target: users.usernameKey })
        .returning();
      if (insertedUsers.length === 0) {
        return 'username-taken';
      }
      const insertedPasskeys = await transaction
        .insert(passkeys)
        .values(toRow(passkey))
        .onConflictDoNothing({ target: passkeys.credentialId })
        .returning();
      if (insertedPasskeys.length === 0) {
        // Also rolls back the user above.
        throw new PasskeyAlreadyRegistered();
      }
      return 'created';
    });
  }
}

export const store = new DrizzleStore();
```

### The plugin

In `src/routes/plugin@passkeys.ts`, keep the challenges in the database too, and remove the import of
`createMemoryChallengeStore`:

```ts
  challenges: store,
```

`onRegistered` stays as it is: `createAccount` returns after the commit, and only then comes the session cookie.

The sessions of the README are still in memory. With more than one process, keep them in the database as well.
