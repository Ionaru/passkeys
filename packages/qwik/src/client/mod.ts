/**
 * The browser side of passkeys, for components. The same client as `@ionaru/passkeys/client`. Contains no server code.
 *
 * @module
 */

export {
  createPasskeyClient,
  PasskeyFailure,
  PasskeyRequestError,
  passkeysSupported,
  toPasskeyFailure,
  WebAuthnError,
} from '@ionaru/passkeys/client';
export type {
  PasskeyClient,
  PasskeyClientConfig,
  PasskeyEndpointConfig,
  PasskeyPaths,
  WebAuthnErrorCode,
} from '@ionaru/passkeys/client';
