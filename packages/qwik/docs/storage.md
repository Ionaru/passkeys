# Storage with Drizzle and PostgreSQL

This replaces the memory store of the [README](../README.md) with a database. It has the same `createAccount` and
`hasUsername`, so `plugin@passkeys.ts` changes in one line.

```sh
npm install drizzle-orm postgres
npm install --save-dev drizzle-kit
```

## Tables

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

Create the tables with your migration tool, for example drizzle-kit.

## The connection

```ts
// src/server/database.ts
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

// This connects at the first query, not at startup.
export const database = drizzle(postgres(process.env['DATABASE_URL'] ?? ''));
```

## The store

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

  async updateCounter(credentialId: string, expected: number, next: number): Promise<boolean> {
    // Compare and write in one statement, so that two sign-ins cannot both use one counter.
    const updated = await database
      .update(passkeys)
      .set({ counter: next })
      .where(and(eq(passkeys.credentialId, credentialId), eq(passkeys.counter, expected)))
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

## The plugin

In `src/routes/plugin@passkeys.ts`, keep the challenges in the database too, and remove the import of
`createMemoryChallengeStore`:

```ts
  challenges: store,
```

With one server process you may keep `createMemoryChallengeStore()`. With more than one, a sign-in can start on one
process and finish on another, so they need this table.

`onRegistered` stays as it is. Its order matters: `createAccount` returns after the commit, and only then comes the session
cookie.

```ts
  onRegistered: async ({ pendingUserId, username, ...credential }, event) => {
    const outcome = await store.createAccount(username, { userId: pendingUserId, ...credential });
    if (outcome === 'username-taken') {
      return Response.json({ error: 'Username is taken' }, { status: 409 });
    }
    startSession(event, pendingUserId);
    return Response.json({ userId: pendingUserId }, { status: 201 });
  },
```

Do not start the session inside the transaction. A cookie that is set on `event.cookie` is sent even when the commit
then fails, and the visitor would be signed in to an account that does not exist.

The sessions of the README are still in memory. With more than one process, keep them in the database as well.

## Shared names

When two accounts may have the same name, remove `.unique()` from `usernameKey`, remove `hasUsername`, and let
`createAccount` insert the user without `onConflictDoNothing`. See [Usernames](../README.md#usernames).

## Another database

- `createPasskey` is one atomic insert that never overwrites. The credential ID is unique over all users.
- `updateCounter` compares and writes in one atomic step. It answers `true` when a passkey matched, also when the counter
  stays the same: synced passkeys always report 0. Some databases count changed rows only.
- Credential IDs are compared with their exact case. On MySQL, use a binary collation.
- Store `userHandle` and return it from `findPasskey`. A sign-in compares it with the one the passkey sends, and skips
  that check when nothing is stored.
- `counter` and `expiresAt` come back as numbers.
- `takeChallenge` removes and returns in one atomic step.
