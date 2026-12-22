/**
 * The browser side of passkeys: a client for the server's endpoints, and the browser ceremonies on their own. Contains no
 * server code and no UI.
 *
 * @module
 */

export { WebAuthnError } from '@simplewebauthn/browser';
export type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
  WebAuthnErrorCode,
} from '@simplewebauthn/browser';
export type { PasskeyEndpointConfig, PasskeyPaths } from '../shared/endpoints.ts';
export {
  CeremonyResultTag,
  createPasskey,
  PasskeyFailure,
  passkeysSupported,
  toPasskeyFailure,
  usePasskey,
} from './browser-ceremony.ts';
export type { CeremonyResult } from './browser-ceremony.ts';
export { createPasskeyClient, PasskeyRequestError } from './passkey-client.ts';
export type { PasskeyClient, PasskeyClientConfig } from './passkey-client.ts';
