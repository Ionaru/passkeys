/**
 * Upper bounds for everything a client sends. They are far above what real authenticators produce, so they only
 * stop input that cannot be genuine. `Characters` counts the base64url text, `Bytes` the decoded value.
 */
export const passkeyLimits = {
  /** WebAuthn caps a credential ID at 1023 bytes. */
  credentialIdBytes: 1023,
  /** WebAuthn caps a user handle at 64 bytes. */
  userHandleBytes: 64,
  userHandleCharacters: 128,
  clientDataCharacters: 4096,
  attestationObjectCharacters: 16_384,
  authenticatorDataCharacters: 4096,
  signatureCharacters: 1024,
  usernameCharacters: 256,
  requestBodyBytes: 65_536,
} as const;
