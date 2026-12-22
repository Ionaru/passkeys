/**
 * The server side of passkeys, for any runtime with Web APIs.
 *
 * - `createPasskeyRoutes` gives you ready-made HTTP endpoints.
 * - `createPasskeyCeremonies` gives you the ceremonies without HTTP.
 * - `createRegistrationOptions`, `verifyRegistration`, `createAuthenticationOptions`, `verifyAuthentication` and
 *   `checkChallenge` are the building blocks without storage, for a host that needs its own order of steps. Such a host
 *   also needs `isChallengeId` and `describeErrorForLog`, for what it does with a client's input.
 *
 * @module
 */

export { createPasskeyCeremonies } from './ceremonies.ts';
export type {
  AuthenticationResult,
  FinishCeremonyInput,
  PasskeyCeremonies,
  PasskeyCeremoniesOptions,
  VerifiedRegistration,
} from './ceremonies.ts';
export {
  ChallengePurpose,
  checkChallenge,
  createMemoryChallengeStore,
  isChallengeId,
} from './challenges.ts';
export type {
  AddChallengeEntry,
  AuthenticateChallengeEntry,
  ChallengeEntry,
  ChallengeExpectations,
  ChallengeStore,
  IssuedChallenge,
  MemoryChallengeStore,
  MemoryChallengeStoreOptions,
  RegisterChallengeEntry,
} from './challenges.ts';
export {
  describeErrorForLog,
  PasskeyAlreadyRegistered,
  PasskeyChallengeInvalid,
  PasskeyChallengeNotOwned,
  PasskeyCredentialIdTooLong,
  PasskeyError,
  PasskeyMissingCredentialId,
  PasskeyNoneRegistered,
  PasskeyUnknownCredential,
  PasskeyVerificationFailed,
} from './errors.ts';
export { assertRelyingPartyConfig } from './relying-party.ts';
export type { RelyingPartyConfig, UserVerification } from './relying-party.ts';
export { createPasskeyRoutes } from './routes.ts';
export type { PasskeyRoute, PasskeyRoutesOptions } from './routes.ts';
export { CreatePasskeyResult } from './store.ts';
export type {
  MaybePromise,
  NewPasskey,
  PasskeyStore,
  StoredPasskey,
  VerifiedCredential,
} from './store.ts';
export {
  challengeTimeToLiveMilliseconds,
  createAuthenticationOptions,
  createRegistrationOptions,
  userHandleFromUserId,
  verifyAuthentication,
  verifyRegistration,
} from './verification.ts';
export type {
  RegistrationOptionsInput,
  VerifiedAuthentication,
  VerifyAuthenticationInput,
  VerifyRegistrationInput,
} from './verification.ts';
export type { PasskeyEndpointConfig, PasskeyPaths } from '../shared/endpoints.ts';
