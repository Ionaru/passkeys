/**
 * The passkey endpoints as an Effect `HttpApiGroup`, with their schemas and errors. Shared by the server and typed
 * clients: contains no server code.
 *
 * @module
 */

export {
  PasskeyAlreadyRegistered,
  PasskeyChallengeInvalid,
  PasskeyLastCredential,
  PasskeyUnknownCredential,
  PasskeyVerificationFailed,
} from './errors.ts';
export { makePasskeyGroup } from './group.ts';
export type {
  AuthenticateEndpoint,
  AuthenticateOptionsEndpoint,
  PasskeyGroup,
  PasskeyGroupOptions,
  RegisterEndpoint,
  RegisterOptionsEndpoint,
} from './group.ts';
export {
  AuthenticationChallengeSchema,
  AuthenticationResponseSchema,
  PasskeyNameSchema,
  PasskeySchema,
  RegistrationChallengeSchema,
  RegistrationResponseSchema,
} from './schemas.ts';
export type { AuthenticationChallenge, Passkey, RegistrationChallenge } from './schemas.ts';
export type { AuthenticationResponse, RegistrationResponse } from '@ionaru/passkeys/api';
