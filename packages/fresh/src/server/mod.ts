/**
 * The server side of passkeys for Fresh 2.x: `passkeyAuth` adds the endpoints to your app. What a host needs from
 * `@ionaru/passkeys/server` is exported here too, so that one import is enough.
 *
 * @module
 */

export {
  createMemoryChallengeStore,
  describeErrorForLog,
  PasskeyAlreadyRegistered,
  PasskeyError,
} from '@ionaru/passkeys/server';
export type {
  AddChallengeEntry,
  AuthenticateChallengeEntry,
  AuthenticationResult,
  ChallengeEntry,
  ChallengeStore,
  CreatePasskeyResult,
  IssuedChallenge,
  MaybePromise,
  MemoryChallengeStore,
  MemoryChallengeStoreOptions,
  NewPasskey,
  PasskeyEndpointConfig,
  PasskeyPaths,
  PasskeyStore,
  RegisterChallengeEntry,
  StoredPasskey,
  UserVerification,
  VerifiedCredential,
  VerifiedRegistration,
} from '@ionaru/passkeys/server';
export { passkeyAuth } from './plugin.ts';
export type { PasskeyConfig } from './plugin.ts';
