import { PasskeyChallengeInvalid, PasskeyChallengeNotOwned } from './errors.ts';
import type { MaybePromise } from './store.ts';

/** What a challenge was issued for. A challenge is only accepted by the ceremony it was issued for. */
// oxlint-disable-next-line eslint/no-redeclare -- a const object and the union of its values
export const ChallengePurpose = {
  /** Creating an account with its first passkey. */
  Register: 'register',
  /** Adding a passkey to a signed-in account. */
  Add: 'add',
  /** Signing in. */
  Authenticate: 'authenticate',
} as const;

/** What a challenge was issued for. */
export type ChallengePurpose = (typeof ChallengePurpose)[keyof typeof ChallengePurpose];

/** What every pending challenge has. */
export interface IssuedChallenge {
  readonly challenge: string;
  /**
   * Epoch milliseconds. From this moment on the challenge is refused. Return it as a number, because some SQL drivers give a
   * `BIGINT` as a string.
   */
  readonly expiresAt: number;
}

/** A challenge for creating an account with its first passkey. */
export interface RegisterChallengeEntry extends IssuedChallenge {
  readonly purpose: 'register';
  /** The ID the new account gets if the host adopts it. No account has it yet. */
  readonly userId: string;
  readonly username: string;
}

/** A challenge for adding a passkey to a signed-in account. */
export interface AddChallengeEntry extends IssuedChallenge {
  readonly purpose: 'add';
  /** The signed-in user the challenge was issued to. */
  readonly userId: string;
}

/** A challenge for signing in. */
export interface AuthenticateChallengeEntry extends IssuedChallenge {
  readonly purpose: 'authenticate';
}

/** A pending challenge as the host stores it: plain JSON. */
export type ChallengeEntry =
  | RegisterChallengeEntry
  | AddChallengeEntry
  | AuthenticateChallengeEntry;

/** The storage the host implements for pending challenges. */
export interface ChallengeStore {
  /**
   * Keeps the entry, at least until `entry.expiresAt`. A ceremony that is never finished leaves its entry behind, so
   * delete entries after that moment, with a time to live or a periodic clean-up.
   */
  saveChallenge(challengeId: string, entry: ChallengeEntry): MaybePromise<void>;
  /**
   * Removes the entry and returns it, or null when there is none. Must be one atomic step, so that a challenge works only
   * once. Returning an expired entry is harmless: the ceremonies refuse it.
   *
   * The ID comes from the client. The ceremonies only pass on UUIDs, but give these entries a table or key prefix of
   * their own, so that an ID can never name something else.
   */
  takeChallenge(challengeId: string): MaybePromise<ChallengeEntry | null>;
}

/** What `crypto.randomUUID()` returns. */
const challengeIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/**
 * Whether a client's challenge ID looks like one from `crypto.randomUUID()`, which is what the ceremonies issue. Ask this
 * before a store gets the ID: the store deletes what it finds, and an ID of another form could name something else in it.
 */
export function isChallengeId(value: unknown): value is string {
  return typeof value === 'string' && challengeIdPattern.test(value);
}

/** What `checkChallenge` needs to know for each purpose. */
export interface ChallengeExpectations {
  readonly register: { readonly now: number };
  readonly add: {
    readonly now: number;
    /** The user who is signed in now. */
    readonly userId: string;
  };
  readonly authenticate: { readonly now: number };
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value !== '';
}

/**
 * Accepts a challenge that was just taken from the store, or throws `PasskeyChallengeInvalid` or
 * `PasskeyChallengeNotOwned`. `now` is in epoch milliseconds. An entry that misses a field counts as invalid, whatever
 * the host's store made of it.
 */
export function checkChallenge<Purpose extends ChallengePurpose>(
  entry: ChallengeEntry | null | undefined,
  purpose: Purpose,
  expectation: ChallengeExpectations[Purpose],
): Extract<ChallengeEntry, { readonly purpose: Purpose }> {
  if (!entry || entry.purpose !== purpose || !isNonEmptyString(entry.challenge)) {
    throw new PasskeyChallengeInvalid();
  }
  if (typeof entry.expiresAt !== 'number') {
    throw new PasskeyChallengeInvalid({
      cause: new TypeError('ChallengeStore.takeChallenge must return expiresAt as a number'),
    });
  }
  if (!(expectation.now < entry.expiresAt)) {
    throw new PasskeyChallengeInvalid();
  }
  if (entry.purpose === ChallengePurpose.Register) {
    if (!isNonEmptyString(entry.userId) || !isNonEmptyString(entry.username)) {
      throw new PasskeyChallengeInvalid();
    }
  }
  if (entry.purpose === ChallengePurpose.Add) {
    if (!isNonEmptyString(entry.userId)) {
      throw new PasskeyChallengeInvalid();
    }
    if (entry.userId !== (expectation as ChallengeExpectations['add']).userId) {
      throw new PasskeyChallengeNotOwned();
    }
  }
  return entry as Extract<ChallengeEntry, { readonly purpose: Purpose }>;
}

/** Settings of `createMemoryChallengeStore`. */
export interface MemoryChallengeStoreOptions {
  /**
   * How many pending challenges to keep per purpose. Defaults to 100000. That many sign-ups take about 35 MB with short
   * usernames and 80 MB with the longest ones.
   */
  readonly capacityPerPurpose?: number;
  /** The current time in epoch milliseconds. Defaults to `Date.now`. */
  readonly now?: () => number;
}

/** A `ChallengeStore` whose methods are synchronous. */
export interface MemoryChallengeStore extends ChallengeStore {
  saveChallenge(challengeId: string, entry: ChallengeEntry): void;
  takeChallenge(challengeId: string): ChallengeEntry | null;
}

interface Partition {
  /** In insertion order, so the first entry is the oldest one. */
  readonly entries: Map<string, ChallengeEntry>;
  /** No entry expires before this time. */
  earliestExpiry: number;
}

/**
 * Entries usually expire in the order they were saved, so looking at the oldest ones is enough. Only a full partition is
 * searched completely, and only when something in it can have expired: otherwise every request of a flood would pay for
 * that search.
 */
function removeExpired(partition: Partition, currentTime: number, capacity: number): void {
  const { entries } = partition;
  for (const [challengeId, { expiresAt }] of entries) {
    if (currentTime < expiresAt) {
      break;
    }
    entries.delete(challengeId);
  }
  if (entries.size < capacity || currentTime < partition.earliestExpiry) {
    return;
  }
  partition.earliestExpiry = Infinity;
  for (const [challengeId, { expiresAt }] of entries) {
    if (currentTime < expiresAt) {
      partition.earliestExpiry = Math.min(partition.earliestExpiry, expiresAt);
    } else {
      entries.delete(challengeId);
    }
  }
}

/**
 * Keeps pending challenges in memory. Only for a server that runs as one process: another process, or the next one after
 * a restart, does not know them.
 *
 * A full purpose drops its oldest challenge, so a flood of started ceremonies can cancel those of real users. Limit the
 * request rate of the endpoints that start one.
 */
export function createMemoryChallengeStore(
  options: MemoryChallengeStoreOptions = {},
): MemoryChallengeStore {
  const { capacityPerPurpose = 100_000, now = Date.now } = options;
  if (!Number.isSafeInteger(capacityPerPurpose) || capacityPerPurpose < 1) {
    throw new TypeError('passkeys: capacityPerPurpose must be a positive whole number');
  }
  const partitions: Readonly<Record<ChallengePurpose, Partition>> = {
    register: { entries: new Map(), earliestExpiry: Infinity },
    add: { entries: new Map(), earliestExpiry: Infinity },
    authenticate: { entries: new Map(), earliestExpiry: Infinity },
  };

  const take = (challengeId: string): ChallengeEntry | null => {
    for (const { entries } of Object.values(partitions)) {
      const entry = entries.get(challengeId);
      if (entry !== undefined) {
        entries.delete(challengeId);
        return entry;
      }
    }
    return null;
  };

  return {
    saveChallenge: (challengeId, entry) => {
      take(challengeId);
      const partition = partitions[entry.purpose];
      removeExpired(partition, now(), capacityPerPurpose);
      for (const oldestId of partition.entries.keys()) {
        if (partition.entries.size < capacityPerPurpose) {
          break;
        }
        partition.entries.delete(oldestId);
      }
      // A copy through JSON shares no memory with the request. Node keeps a whole URL alive for a username cut from it.
      partition.entries.set(challengeId, JSON.parse(JSON.stringify(entry)) as ChallengeEntry);
      partition.earliestExpiry = Math.min(partition.earliestExpiry, entry.expiresAt);
    },
    takeChallenge: (challengeId) => {
      const entry = take(challengeId);
      return entry !== null && now() < entry.expiresAt ? entry : null;
    },
  };
}
