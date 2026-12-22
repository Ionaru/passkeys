# Storage

The library stores nothing itself. You provide two services on your database, `PasskeyStore` and `PasskeyUnitOfWork`, and
create accounts in your `onRegistered` hook.

- `PasskeyStore` is the passkey table. Its methods cannot fail: turn a failure of the database into a defect with
  `Effect.orDie`.
- `PasskeyUnitOfWork` runs an effect in a transaction for one user. The methods of the store must take part in it.

The comments on [`PasskeyStore`](https://jsr.io/@ionaru/effect-passkeys/doc/server/~/PasskeyStoreShape) say what each method
must do.

## Example: Effect SQL and PostgreSQL

Written with `SqlClient` from `effect/sql`, for a site where usernames are unique. Any other library works as well.

```sql
CREATE TABLE users (
  id text PRIMARY KEY,
  username text NOT NULL UNIQUE
);

CREATE TABLE passkeys (
  credential_id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  public_key text NOT NULL,
  counter bigint NOT NULL,
  transports text NOT NULL,
  backed_up boolean NOT NULL,
  name text NOT NULL,
  created_at bigint NOT NULL,
  last_used_at bigint
);

CREATE INDEX passkeys_user_id ON passkeys (user_id);
```

- The primary key makes the credential ID unique over all users.
- PostgreSQL compares text with its exact case. Give the column a case-sensitive collation in a database that does not.
- A counter goes up to 4,294,967,295, which does not fit in an `integer`.

```ts
// storage.ts
import {
  PasskeyStore,
  PasskeyUnitOfWork,
  type StoredPasskey,
} from '@ionaru/effect-passkeys/server';
import { Effect, Layer, Option } from 'effect';
import { SqlClient } from 'effect/sql';

interface PasskeyRow {
  readonly credential_id: string;
  readonly user_id: string;
  readonly public_key: string;
  readonly counter: number | string;
  readonly transports: string;
  readonly backed_up: boolean;
  readonly name: string;
  readonly created_at: number | string;
  readonly last_used_at: number | string | null;
}

/** Some drivers give a `bigint` as text, so the numbers are converted. */
const fromRow = (row: PasskeyRow): StoredPasskey => ({
  credentialId: row.credential_id,
  userId: row.user_id,
  publicKey: row.public_key,
  counter: Number(row.counter),
  transports: JSON.parse(row.transports),
  backedUp: row.backed_up,
  name: row.name,
  createdAt: Number(row.created_at),
  lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
});

/** Inserts a passkey, or changes nothing when its credential ID exists. Answers whether it was inserted. */
export const insertPasskey = (sql: SqlClient.SqlClient, passkey: StoredPasskey) =>
  sql`
    INSERT INTO passkeys ${sql.insert({
      credential_id: passkey.credentialId,
      user_id: passkey.userId,
      public_key: passkey.publicKey,
      counter: passkey.counter,
      transports: JSON.stringify(passkey.transports),
      backed_up: passkey.backedUp,
      name: passkey.name,
      created_at: passkey.createdAt,
      last_used_at: passkey.lastUsedAt,
    })}
    ON CONFLICT (credential_id) DO NOTHING
    RETURNING credential_id
  `.pipe(Effect.map((rows) => rows.length === 1));

export const PasskeyStoreLive = Layer.effect(PasskeyStore)(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      findPasskey: (credentialId) =>
        sql<PasskeyRow>`SELECT * FROM passkeys WHERE credential_id = ${credentialId}`.pipe(
          Effect.map(([row]) => (row === undefined ? Option.none() : Option.some(fromRow(row)))),
          Effect.orDie,
        ),
      listPasskeys: (userId) =>
        sql<PasskeyRow>`SELECT * FROM passkeys WHERE user_id = ${userId}`.pipe(
          Effect.map((rows) => rows.map(fromRow)),
          Effect.orDie,
        ),
      createPasskey: (passkey) =>
        insertPasskey(sql, passkey).pipe(
          Effect.map((inserted) => (inserted ? 'created' : 'duplicate')),
          Effect.orDie,
        ),
      updateCounter: (userId, credentialId, expected, next, usedAt) =>
        sql`
          UPDATE passkeys SET counter = ${next}, last_used_at = ${usedAt}
          WHERE user_id = ${userId} AND credential_id = ${credentialId} AND counter = ${expected}
          RETURNING credential_id
        `.pipe(
          Effect.map((rows) => rows.length === 1),
          Effect.orDie,
        ),
      deletePasskey: (userId, credentialId, keepLast) =>
        Effect.gen(function* () {
          const owned = yield* sql<{ readonly credential_id: string }>`
            SELECT credential_id FROM passkeys WHERE user_id = ${userId}
          `;
          if (!owned.some((row) => row.credential_id === credentialId)) {
            return 'not_found' as const;
          }
          if (keepLast && owned.length === 1) {
            return 'last_passkey' as const;
          }
          yield* sql`DELETE FROM passkeys WHERE credential_id = ${credentialId}`;
          return 'deleted' as const;
        }).pipe(Effect.orDie),
      findUsername: (userId) =>
        sql<{ readonly username: string }>`SELECT username FROM users WHERE id = ${userId}`.pipe(
          Effect.map(([row]) => (row === undefined ? Option.none() : Option.some(row.username))),
          Effect.orDie,
        ),
    };
  }),
);

export const PasskeyUnitOfWorkLive = Layer.effect(PasskeyUnitOfWork)(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return PasskeyUnitOfWork.fromTransaction((userId, effect) =>
      // The lock makes the changes of one user wait for each other.
      sql.withTransaction(
        Effect.andThen(sql`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`, effect),
      ),
    );
  }),
);
```

`deletePasskey` reads and then deletes, which is one atomic step only because of that lock. Without it, a user with two
passkeys who removes both at the same moment has none left.

`fromTransaction` turns a failure of the transaction itself, such as a lost connection, into a defect. The failures of the
effect pass through, after they rolled the transaction back.

To retry a transaction after a conflict, for example at the `SERIALIZABLE` level, turn the conflict back into a failure first,
with `Effect.catchDefect` around `sql.withTransaction`. The methods of the store made it a defect, which `Effect.retry` does
not retry.

The first passkey is stored together with the account. This is the `Accounts` service that the README uses:

```ts
// accounts.ts
import type { VerifiedRegistration } from '@ionaru/effect-passkeys/server';
import { Context, Effect, Layer } from 'effect';
import { SqlClient } from 'effect/sql';

import { insertPasskey } from './storage.ts';

export class Accounts extends Context.Service<
  Accounts,
  {
    readonly hasUsername: (username: string) => Effect.Effect<boolean>;
    readonly create: (
      registration: VerifiedRegistration,
    ) => Effect.Effect<'created' | 'username-taken' | 'duplicate-passkey'>;
  }
>()('Accounts') {}

export const AccountsLive = Layer.effect(Accounts)(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      hasUsername: (username) =>
        sql`SELECT id FROM users WHERE username = ${username}`.pipe(
          Effect.map((rows) => rows.length === 1),
          Effect.orDie,
        ),
      create: ({ userId, username, passkey }) =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              const users = yield* sql`
                INSERT INTO users ${sql.insert({ id: userId, username })}
                ON CONFLICT (username) DO NOTHING
                RETURNING id
              `;
              if (users.length === 0) {
                return 'username-taken' as const;
              }
              if (!(yield* insertPasskey(sql, passkey))) {
                return yield* Effect.fail('duplicate-passkey' as const); // undoes the account
              }
              return 'created' as const;
            }),
          )
          .pipe(
            Effect.catch((failure) =>
              failure === 'duplicate-passkey' ? Effect.succeed(failure) : Effect.die(failure),
            ),
          ),
    };
  }),
);
```

## Challenges for more than one process

`PasskeyChallenges.memory()` keeps pending challenges in the process. When several processes serve the site, keep them in
the database:

```sql
CREATE TABLE passkey_challenges (
  id uuid PRIMARY KEY,
  entry jsonb NOT NULL,
  expires_at bigint NOT NULL
);

CREATE INDEX passkey_challenges_expires_at ON passkey_challenges (expires_at);
```

```ts
// challenges.ts
import { type ChallengeEntry, PasskeyChallenges } from '@ionaru/effect-passkeys/server';
import { Effect, Layer, Option } from 'effect';
import { SqlClient } from 'effect/sql';

export const PasskeyChallengesLive = Layer.effect(PasskeyChallenges)(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      put: (challengeId, entry) =>
        sql`
          INSERT INTO passkey_challenges (id, entry, expires_at)
          VALUES (${challengeId}, ${JSON.stringify(entry)}, ${entry.expiresAt})
        `.pipe(Effect.orDie),
      take: (challengeId) =>
        sql<{ readonly entry: ChallengeEntry }>`
          DELETE FROM passkey_challenges WHERE id = ${challengeId} RETURNING entry
        `.pipe(
          Effect.map(([row]) => (row === undefined ? Option.none() : Option.some(row.entry))),
          Effect.orDie,
        ),
    };
  }),
);
```

Run `DELETE FROM passkey_challenges WHERE expires_at < <now in milliseconds>` from time to time, for ceremonies that nobody
finished.
