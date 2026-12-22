/**
 * The server side of passkeys for Effect.
 *
 * - `makePasskeyHandlers` implements the endpoints of `makePasskeyGroup` from `@ionaru/effect-passkeys/api`.
 * - `beginRegistration`, `finishRegistration` and the others are the ceremonies without HTTP.
 * - `PasskeyConfig`, `PasskeyStore`, `PasskeyChallenges` and `PasskeyUnitOfWork` are the services the host provides.
 *
 * @module
 */

export {
  beginAddPasskey,
  beginAuthentication,
  beginRegistration,
  finishAddPasskey,
  finishAuthentication,
  finishRegistration,
  listPasskeys,
  removePasskey,
  toPasskey,
} from './ceremonies.ts';
export type {
  FinishInput,
  NewAccount,
  RemovedPasskey,
  VerifiedRegistration,
} from './ceremonies.ts';
export { PasskeyChallenges } from './challenges.ts';
export type { PasskeyChallengesShape } from './challenges.ts';
export { PasskeyConfig } from './config.ts';
export type { PasskeyConfigShape } from './config.ts';
export { makePasskeyHandlers, passkeyRouterConfig } from './handlers.ts';
export type { PasskeyGroupLike, PasskeyHandlersOptions, PasskeyHooks } from './handlers.ts';
export { DeletePasskeyResult, PasskeyStore } from './store.ts';
export type { PasskeyStoreShape, StoredPasskey, VerifiedPasskey } from './store.ts';
export { PasskeyUnitOfWork } from './unit-of-work.ts';
export type { PasskeyUnitOfWorkShape } from './unit-of-work.ts';
export { CreatePasskeyResult } from '@ionaru/passkeys/server';
export type {
  AddChallengeEntry,
  AuthenticateChallengeEntry,
  ChallengeEntry,
  IssuedChallenge,
  MemoryChallengeStoreOptions,
  RegisterChallengeEntry,
  RelyingPartyConfig,
  UserVerification,
} from '@ionaru/passkeys/server';
