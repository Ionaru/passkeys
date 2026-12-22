import { passkeyErrorStatus } from '../api/errors.ts';
import type { PasskeyErrorTag } from '../api/errors.ts';

/**
 * An expected ceremony failure: the client's request was wrong, not the server. Every other error that the
 * ceremonies throw is a server fault.
 *
 * `message` and `cause` are for logs. They can describe the server's configuration, so never send them to a client.
 */
export abstract class PasskeyError extends Error {
  /** Which failure this is. */
  readonly _tag: PasskeyErrorTag;
  /** The HTTP status that belongs to this failure. */
  readonly status: number;

  constructor(tag: PasskeyErrorTag, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = tag;
    this._tag = tag;
    this.status = passkeyErrorStatus[tag];
  }
}

/**
 * Whether this is a `PasskeyError`, also when it comes from another copy of this library, which `instanceof` misses. A
 * host and an adapter can each load their own.
 */
export function isPasskeyError(error: unknown): error is PasskeyError {
  return (
    error instanceof Error &&
    '_tag' in error &&
    typeof error._tag === 'string' &&
    Object.hasOwn(passkeyErrorStatus, error._tag)
  );
}

const maximumLoggedCharacters = 300;

/**
 * What went wrong, as text for a log: on one line and at most 300 characters, because it can quote the client's input. Pass
 * the `cause` of a `PasskeyError`, or the error itself when it has none.
 */
export function describeErrorForLog(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.slice(0, maximumLoggedCharacters).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ');
}

/** The challenge is unknown, expired, already used or issued for another purpose. */
export class PasskeyChallengeInvalid extends PasskeyError {
  declare readonly _tag: 'PasskeyChallengeInvalid';

  constructor(options?: ErrorOptions) {
    super(
      'PasskeyChallengeInvalid',
      'The challenge is unknown, expired, already used or issued for another purpose',
      options,
    );
  }
}

/** The challenge was issued to another signed-in user. */
export class PasskeyChallengeNotOwned extends PasskeyError {
  declare readonly _tag: 'PasskeyChallengeNotOwned';

  constructor(options?: ErrorOptions) {
    super('PasskeyChallengeNotOwned', 'The challenge was issued to another user', options);
  }
}

/** The sign-in response has no credential ID. */
export class PasskeyMissingCredentialId extends PasskeyError {
  declare readonly _tag: 'PasskeyMissingCredentialId';

  constructor(options?: ErrorOptions) {
    super('PasskeyMissingCredentialId', 'The response has no credential ID', options);
  }
}

/** The new credential ID is longer than WebAuthn allows. */
export class PasskeyCredentialIdTooLong extends PasskeyError {
  declare readonly _tag: 'PasskeyCredentialIdTooLong';

  constructor(options?: ErrorOptions) {
    super('PasskeyCredentialIdTooLong', 'The credential ID is longer than 1023 bytes', options);
  }
}

/** The WebAuthn response did not verify. The reason is in `cause`. */
export class PasskeyVerificationFailed extends PasskeyError {
  declare readonly _tag: 'PasskeyVerificationFailed';

  constructor(options?: ErrorOptions) {
    super('PasskeyVerificationFailed', 'The WebAuthn response did not verify', options);
  }
}

/** No stored passkey has that credential ID. */
export class PasskeyUnknownCredential extends PasskeyError {
  declare readonly _tag: 'PasskeyUnknownCredential';

  constructor(options?: ErrorOptions) {
    super('PasskeyUnknownCredential', 'No stored passkey has this credential ID', options);
  }
}

/** Sign-in was started while no passkey exists at all. */
export class PasskeyNoneRegistered extends PasskeyError {
  declare readonly _tag: 'PasskeyNoneRegistered';

  constructor(options?: ErrorOptions) {
    super('PasskeyNoneRegistered', 'No passkey is registered yet', options);
  }
}

/**
 * The new credential ID is already stored, for any user. Throw it from `onRegistered` when `createPasskey` answers
 * `duplicate`, after rolling back the new account.
 */
export class PasskeyAlreadyRegistered extends PasskeyError {
  declare readonly _tag: 'PasskeyAlreadyRegistered';

  constructor(options?: ErrorOptions) {
    super('PasskeyAlreadyRegistered', 'A stored passkey already has this credential ID', options);
  }
}
