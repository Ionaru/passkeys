import { PasskeyError } from './errors.ts';
import type { MaybePromise } from './store.ts';
import { challengeTimeToLiveMilliseconds } from './verification.ts';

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

/**
 * Accepts a challenge that was just taken from the store, or throws a `PasskeyError` with the tag
 * `PasskeyChallengeInvalid` or `PasskeyChallengeNotOwned`. `now` is in epoch milliseconds.
 */
export function checkChallenge<Purpose extends ChallengePurpose>(
  entry: ChallengeEntry | null | undefined,
  purpose: Purpose,
  expectation: ChallengeExpectations[Purpose],
): Extract<ChallengeEntry, { readonly purpose: Purpose }> {
  if (!entry?.challenge || entry.purpose !== purpose) {
    throw new PasskeyError('PasskeyChallengeInvalid');
  }
  if (typeof entry.expiresAt !== 'number') {
    throw new PasskeyError('PasskeyChallengeInvalid', {
      cause: new TypeError('ChallengeStore.takeChallenge must return expiresAt as a number'),
    });
  }
  if (!(expectation.now < entry.expiresAt)) {
    throw new PasskeyError('PasskeyChallengeInvalid');
  }
  if (
    entry.purpose === ChallengePurpose.Add &&
    entry.userId !== (expectation as ChallengeExpectations['add']).userId
  ) {
    throw new PasskeyError('PasskeyChallengeNotOwned');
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
}

/** A `ChallengeStore` whose methods are synchronous. */
export interface MemoryChallengeStore extends ChallengeStore {
  saveChallenge(challengeId: string, entry: ChallengeEntry): void;
  takeChallenge(challengeId: string): ChallengeEntry | null;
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
  const { capacityPerPurpose = 100_000 } = options;
  if (!Number.isSafeInteger(capacityPerPurpose) || capacityPerPurpose < 1) {
    throw new TypeError('passkeys: capacityPerPurpose must be a positive whole number');
  }
  /** In insertion order. The ceremonies give every challenge the same time to live, so the first one expires first. */
  const entriesByPurpose: Readonly<Record<ChallengePurpose, Map<string, ChallengeEntry>>> = {
    register: new Map(),
    add: new Map(),
    authenticate: new Map(),
  };

  return {
    saveChallenge: (challengeId, entry) => {
      const entries = entriesByPurpose[entry.purpose];
      // Taken from the entry, so that this follows the clock of whoever issued it.
      const currentTime = entry.expiresAt - challengeTimeToLiveMilliseconds;
      for (const [oldestId, { expiresAt }] of entries) {
        if (entries.size < capacityPerPurpose && currentTime < expiresAt) {
          break;
        }
        entries.delete(oldestId);
      }
      // A copy through JSON shares no memory with the request. Node keeps a whole URL alive for a username cut from it.
      entries.set(challengeId, JSON.parse(JSON.stringify(entry)) as ChallengeEntry);
    },
    takeChallenge: (challengeId) => {
      for (const entries of Object.values(entriesByPurpose)) {
        const entry = entries.get(challengeId);
        if (entry !== undefined) {
          entries.delete(challengeId);
          return entry;
        }
      }
      return null;
    },
  };
}
