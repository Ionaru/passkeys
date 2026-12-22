/**
 * The browser's side of a passkey ceremony, for a page that talks to the server with its own client, such as
 * `HttpApiClient`. Loads no Effect code.
 *
 * @module
 */

export {
  CeremonyResultTag,
  createPasskey,
  PasskeyFailure,
  passkeysSupported,
  toPasskeyFailure,
  usePasskey,
  WebAuthnError,
} from '@ionaru/passkeys/client';
export type {
  AuthenticationResponseJSON,
  CeremonyResult,
  RegistrationResponseJSON,
  WebAuthnErrorCode,
} from '@ionaru/passkeys/client';
