import { passkeyErrorStatus } from '@ionaru/passkeys/api';
import { type Cause, Schema } from 'effect';

type PasskeyErrorClass<Self, Tag extends string> = Schema.Class<
  Self,
  Schema.TaggedStruct<Tag, Record<never, never>>,
  Cause.YieldableError
>;

const PasskeyChallengeInvalidBase: PasskeyErrorClass<
  PasskeyChallengeInvalid,
  'PasskeyChallengeInvalid'
> = Schema.TaggedError<PasskeyChallengeInvalid>()(
  'PasskeyChallengeInvalid',
  {},
  { httpApiStatus: passkeyErrorStatus.PasskeyChallengeInvalid },
);

/** The challenge is unknown, expired or used, or was issued for another purpose or user (HTTP 400). */
export class PasskeyChallengeInvalid extends PasskeyChallengeInvalidBase {}

const PasskeyVerificationFailedBase: PasskeyErrorClass<
  PasskeyVerificationFailed,
  'PasskeyVerificationFailed'
> = Schema.TaggedError<PasskeyVerificationFailed>()(
  'PasskeyVerificationFailed',
  {},
  { httpApiStatus: passkeyErrorStatus.PasskeyVerificationFailed },
);

/** The WebAuthn response did not verify (HTTP 401). The reason is only in the server's log. */
export class PasskeyVerificationFailed extends PasskeyVerificationFailedBase {}

const PasskeyUnknownCredentialBase: PasskeyErrorClass<
  PasskeyUnknownCredential,
  'PasskeyUnknownCredential'
> = Schema.TaggedError<PasskeyUnknownCredential>()(
  'PasskeyUnknownCredential',
  {},
  { httpApiStatus: passkeyErrorStatus.PasskeyUnknownCredential },
);

/** No stored passkey has that credential ID (HTTP 404). */
export class PasskeyUnknownCredential extends PasskeyUnknownCredentialBase {}

const PasskeyAlreadyRegisteredBase: PasskeyErrorClass<
  PasskeyAlreadyRegistered,
  'PasskeyAlreadyRegistered'
> = Schema.TaggedError<PasskeyAlreadyRegistered>()(
  'PasskeyAlreadyRegistered',
  {},
  { httpApiStatus: passkeyErrorStatus.PasskeyAlreadyRegistered },
);

/**
 * The credential ID is already stored, for any user (HTTP 409). Fail with it from `onRegistered` when storing the first
 * passkey finds a duplicate, so that the new account is rolled back.
 */
export class PasskeyAlreadyRegistered extends PasskeyAlreadyRegisteredBase {}

const PasskeyLastCredentialBase: PasskeyErrorClass<PasskeyLastCredential, 'PasskeyLastCredential'> =
  Schema.TaggedError<PasskeyLastCredential>()('PasskeyLastCredential', {}, { httpApiStatus: 409 });

/** It is the user's only passkey, and `keepLastPasskey` is on (HTTP 409). */
export class PasskeyLastCredential extends PasskeyLastCredentialBase {}
