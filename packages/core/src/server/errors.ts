import { passkeyErrorStatus } from '../api/errors.ts';
import type { PasskeyErrorTag } from '../api/errors.ts';

/** What a client reads for each failure. Fixed, so that it never describes the server: the detail is in `cause`. */
export const passkeyErrorTexts: Readonly<Record<PasskeyErrorTag, string>> = {
  PasskeyChallengeInvalid: 'Invalid challenge',
  PasskeyChallengeNotOwned: 'Challenge does not belong to the signed-in user',
  PasskeyMissingCredentialId: 'Missing credential id',
  PasskeyCredentialIdTooLong: 'Credential ID too long',
  PasskeyVerificationFailed: 'Verification failed',
  PasskeyUnknownCredential: 'Unknown credential',
  PasskeyNoneRegistered: 'No passkeys registered',
  PasskeyAlreadyRegistered: 'Credential already registered',
};

/**
 * An expected ceremony failure: the client's request was wrong, not the server. `_tag` says which one. Every other error
 * that the ceremonies throw is a server fault.
 *
 * `cause` is for logs. It can describe the server's configuration, so never send it to a client.
 */
export class PasskeyError extends Error {
  /** Which failure this is. */
  readonly _tag: PasskeyErrorTag;
  /** The HTTP status that belongs to this failure. */
  readonly status: number;

  constructor(tag: PasskeyErrorTag, options?: ErrorOptions) {
    super(passkeyErrorTexts[tag], options);
    this.name = tag;
    this._tag = tag;
    this.status = passkeyErrorStatus[tag];
  }
}

/**
 * The new credential ID is already stored, for any user. Throw it from `onRegistered` when `createPasskey` answers
 * `duplicate`, after rolling back the new account.
 */
export class PasskeyAlreadyRegistered extends PasskeyError {
  constructor(options?: ErrorOptions) {
    super('PasskeyAlreadyRegistered', options);
  }
}

/** The failure of a response that does not verify. `reason` is for the log. */
export function verificationFailed(reason: string): PasskeyError {
  return new PasskeyError('PasskeyVerificationFailed', { cause: new Error(reason) });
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
