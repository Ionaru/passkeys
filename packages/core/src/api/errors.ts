/**
 * The HTTP status that belongs to each expected ceremony failure, by its tag.
 *
 * - `PasskeyChallengeInvalid`: the challenge is unknown, expired, already used or issued for another purpose.
 * - `PasskeyChallengeNotOwned`: the challenge was issued to another signed-in user.
 * - `PasskeyMissingCredentialId`: the sign-in response has no credential ID.
 * - `PasskeyCredentialIdTooLong`: the new credential ID is longer than WebAuthn allows.
 * - `PasskeyVerificationFailed`: the WebAuthn response did not verify.
 * - `PasskeyUnknownCredential`: no stored passkey has that credential ID.
 * - `PasskeyNoneRegistered`: sign-in was started while no passkey exists at all.
 * - `PasskeyAlreadyRegistered`: the new credential ID is already stored, for any user.
 */
export const passkeyErrorStatus = {
  PasskeyChallengeInvalid: 400,
  PasskeyChallengeNotOwned: 401,
  PasskeyMissingCredentialId: 401,
  PasskeyCredentialIdTooLong: 401,
  PasskeyVerificationFailed: 401,
  PasskeyUnknownCredential: 404,
  PasskeyNoneRegistered: 404,
  PasskeyAlreadyRegistered: 409,
} as const;

/** The tag of an expected ceremony failure. Branch on this, never on a message. */
export type PasskeyErrorTag = keyof typeof passkeyErrorStatus;
