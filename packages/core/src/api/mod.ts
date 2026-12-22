/**
 * Types and constants shared by browsers and servers. Contains no server code.
 *
 * @module
 */

export { passkeyErrorStatus } from './errors.ts';
export type { PasskeyErrorTag } from './errors.ts';
export { passkeyLimits } from './limits.ts';
export type {
  AuthenticationOptions,
  AuthenticationResponse,
  PasskeyChallenge,
  RegistrationOptions,
  RegistrationResponse,
} from './types.ts';
