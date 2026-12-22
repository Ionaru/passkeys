/** A value, or a promise for it. Every method of a port may be synchronous or asynchronous. */
export type MaybePromise<Value> = Value | Promise<Value>;

/** A passkey as the ceremonies read it back from the store. */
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
  /** How the browser can reach the authenticator. Null when unknown. */
  readonly transports: readonly string[] | null;
  /**
   * The user handle the passkey was created with, base64url. Null or absent for a passkey that was stored without it;
   * then a sign-in does not compare it.
   */
  readonly userHandle?: string | null;
}

/** What a verified registration yields: the new passkey, without the account it belongs to. */
export interface VerifiedCredential {
  /** The credential ID, base64url. */
  readonly credentialId: string;
  /** The public key in COSE format, base64url. */
  readonly publicKey: string;
  /** The signature counter, an unsigned 32-bit number: a signed 32-bit integer is too small for it. */
  readonly counter: number;
  /** How the browser can reach the authenticator. Empty when unknown. */
  readonly transports: readonly string[];
  /** The user handle the passkey was created with, base64url. */
  readonly userHandle: string;
  /** Whether the passkey is synced or backed up, so that losing the device does not lose the passkey. */
  readonly backedUp: boolean;
  /** Whether the authenticator verified the user. Always true when `userVerification` is `required`. */
  readonly userVerified: boolean;
}

/** A new passkey, as `PasskeyStore.createPasskey` receives it. Store at least the fields of `StoredPasskey`. */
export interface NewPasskey extends VerifiedCredential {
  readonly userId: string;
}

/** The outcome of `PasskeyStore.createPasskey`. */
// oxlint-disable-next-line eslint/no-redeclare -- a const object and the union of its values
export const CreatePasskeyResult = {
  Created: 'created',
  Duplicate: 'duplicate',
} as const;

/** The outcome of `PasskeyStore.createPasskey`. */
export type CreatePasskeyResult = (typeof CreatePasskeyResult)[keyof typeof CreatePasskeyResult];

/** The storage the host implements for passkeys. */
export interface PasskeyStore {
  /**
   * The passkey with this exact, case-sensitive credential ID, whichever user owns it. Must see the latest writes: a
   * stale read lets a duplicate through or fails a valid sign-in.
   */
  findPasskey(credentialId: string): MaybePromise<StoredPasskey | null>;
  /** The passkeys of one user. They tell the browser which authenticators already have one. */
  listPasskeys(userId: string): MaybePromise<readonly StoredPasskey[]>;
  /**
   * Stores a new passkey, or answers `duplicate` and changes nothing when any user already has this credential ID. Must
   * be one atomic step, such as an insert on a unique column, and must never overwrite: the client chooses the ID, so
   * overwriting would hand someone else's account to the client.
   */
  createPasskey(passkey: NewPasskey): MaybePromise<CreatePasskeyResult>;
  /**
   * Sets the counter of this user's passkey to `next`, only if it still is `expected`, in one atomic step. True when a
   * passkey matched, also when `next` equals `expected`: synced passkeys always report 0. Some databases count changed
   * rows only and would answer false then. False makes the sign-in fail.
   *
   * Compare the user ID as well: the passkey can have been removed, and its ID registered to another account, since
   * `findPasskey` returned it.
   */
  updateCounter(
    userId: string,
    credentialId: string,
    expected: number,
    next: number,
  ): MaybePromise<boolean>;
  /** The name to show for an account when it gets another passkey. Null when the user does not exist. */
  findUsername(userId: string): MaybePromise<string | null>;
  /**
   * Whether any passkey exists at all. Optional: with it, starting a sign-in on an empty site fails with
   * `PasskeyNoneRegistered` instead of showing a prompt that cannot succeed.
   */
  hasAnyPasskeys?(): MaybePromise<boolean>;
}
