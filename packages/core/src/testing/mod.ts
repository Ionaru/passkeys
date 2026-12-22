/**
 * A software authenticator for tests. Do not use it in production code.
 *
 * @module
 */

export { createSoftAuthenticator } from './soft-authenticator.ts';
export type {
  SoftAuthenticateOverrides,
  SoftAuthenticator,
  SoftCredential,
  SoftRegisterOverrides,
} from './soft-authenticator.ts';
