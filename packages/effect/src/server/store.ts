import { Context, type Effect, type Option } from 'effect';

/** A passkey as the host stores it. */
export interface StoredPasskey {
  readonly userId: string;
  /** The credential ID, base64url. */
  readonly credentialId: string;
  /** The public key in COSE format, base64url. */
  readonly publicKey: string;
  /**
   * The signature counter, an unsigned 32-bit number: a signed 32-bit integer is too small for it. Return it as a number,
   * because some SQL drivers give a `BIGINT` as a string.
   */
  readonly counter: number;
  /** How the browser can reach the authenticator. Empty when unknown. */
  readonly transports: ReadonlyArray<string>;
  /** Whether the passkey is synced or backed up, so that losing the device does not lose the passkey. */
  readonly backedUp: boolean;
  /** The name its owner sees. */
  readonly name: string;
  /** Epoch milliseconds. */
  readonly createdAt: number;
  /** Epoch milliseconds, or null when nobody signed in with it yet. */
  readonly lastUsedAt: number | null;
}

/** A passkey right after a ceremony verified it. */
export interface VerifiedPasskey extends StoredPasskey {
  /** Whether the authenticator verified the user. Always true when `userVerification` is `required`. */
  readonly userVerified: boolean;
}

/** The outcome of `PasskeyStore.createPasskey`. */
// oxlint-disable-next-line eslint/no-redeclare -- a const object and the union of its values
export const CreatePasskeyResult = {
  Created: 'created',
  Duplicate: 'duplicate',
} as const;

/** The outcome of `PasskeyStore.createPasskey`. */
export type CreatePasskeyResult = (typeof CreatePasskeyResult)[keyof typeof CreatePasskeyResult];

/** The outcome of `PasskeyStore.deletePasskey`. */
// oxlint-disable-next-line eslint/no-redeclare -- a const object and the union of its values
export const DeletePasskeyResult = {
  Deleted: 'deleted',
  NotFound: 'not_found',
  LastPasskey: 'last_passkey',
} as const;

/** The outcome of `PasskeyStore.deletePasskey`. */
export type DeletePasskeyResult = (typeof DeletePasskeyResult)[keyof typeof DeletePasskeyResult];

/** The storage the host implements for passkeys. */
export interface PasskeyStoreShape {
  /**
   * The passkey with this exact, case-sensitive credential ID, whichever user owns it. Must see the latest writes: a
   * stale read lets a duplicate through or fails a valid sign-in.
   */
  readonly findPasskey: (credentialId: string) => Effect.Effect<Option.Option<StoredPasskey>>;
  /** The passkeys of one user, in any order. */
  readonly listPasskeys: (userId: string) => Effect.Effect<ReadonlyArray<StoredPasskey>>;
  /**
   * Stores a new passkey, or answers `Duplicate` and changes nothing when any user already has this credential ID. Must
   * be one atomic step, such as an insert on a unique column, and must never overwrite: the client chooses the ID, so
   * overwriting would hand someone else's account to the client.
   */
  readonly createPasskey: (passkey: VerifiedPasskey) => Effect.Effect<CreatePasskeyResult>;
  /**
   * Sets the counter of this user's passkey to `next` and its last use to `usedAt`, only if the counter still is `expected`, in
   * one atomic step. True when a passkey matched, also when `next` equals `expected`: synced passkeys always report 0. False makes the
   * sign-in fail.
   */
  readonly updateCounter: (
    userId: string,
    credentialId: string,
    expected: number,
    next: number,
    usedAt: number,
  ) => Effect.Effect<boolean>;
  /**
   * Deletes one passkey of one user, in one atomic step. `NotFound` when this user has no passkey with that ID.
   * `LastPasskey`, and nothing is deleted, when `keepLast` is true and it is the user's only one.
   */
  readonly deletePasskey: (
    userId: string,
    credentialId: string,
    keepLast: boolean,
  ) => Effect.Effect<DeletePasskeyResult>;
  /** The name to show for an account when it gets another passkey. None when the user does not exist. */
  readonly findUsername: (userId: string) => Effect.Effect<Option.Option<string>>;
}

const PasskeyStoreBase: Context.ServiceClass<
  PasskeyStore,
  '@ionaru/effect-passkeys/PasskeyStore',
  PasskeyStoreShape
> = Context.Service<PasskeyStore, PasskeyStoreShape>()('@ionaru/effect-passkeys/PasskeyStore');

/**
 * The host's passkey storage. Its methods cannot fail: turn a failure of the database into a defect, for example with
 * `Effect.orDie`. The client then gets a 500.
 */
export class PasskeyStore extends PasskeyStoreBase {}
