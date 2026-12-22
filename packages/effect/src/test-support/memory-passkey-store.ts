import { CreatePasskeyResult } from '@ionaru/passkeys/server';
import { Effect, Layer, Option } from 'effect';

import {
  DeletePasskeyResult,
  PasskeyStore,
  type PasskeyStoreShape,
  type StoredPasskey,
} from '../server/store.ts';
import { CurrentRun } from './recording-unit-of-work.ts';

/** One call of a store method, with the `CurrentRun` of that moment. */
export interface StoreCall {
  readonly method: keyof PasskeyStoreShape;
  readonly run: string | undefined;
}

export interface MemoryPasskeyStore {
  readonly layer: Layer.Layer<PasskeyStore>;
  /** By credential ID. Tests may read and fill it. */
  readonly passkeys: Map<string, StoredPasskey>;
  /** Username by user ID. Tests may fill it. */
  readonly usernames: Map<string, string>;
  readonly calls: ReadonlyArray<StoreCall>;
}

/** An in-memory `PasskeyStore`. `overrides` replaces methods, to answer wrongly for example. */
export function createMemoryPasskeyStore(
  overrides: Partial<PasskeyStoreShape> = {},
): MemoryPasskeyStore {
  const passkeys = new Map<string, StoredPasskey>();
  const usernames = new Map<string, string>();
  const calls: StoreCall[] = [];

  const recorded = <Result>(
    method: keyof PasskeyStoreShape,
    run: () => Result,
  ): Effect.Effect<Result> =>
    Effect.gen(function* () {
      calls.push({ method, run: yield* CurrentRun });
      return run();
    });

  const layer = Layer.succeed(PasskeyStore)({
    findPasskey: (credentialId) =>
      recorded('findPasskey', () => Option.fromUndefinedOr(passkeys.get(credentialId))),
    listPasskeys: (userId) =>
      recorded('listPasskeys', () =>
        [...passkeys.values()].filter((passkey) => passkey.userId === userId),
      ),
    createPasskey: (passkey) =>
      recorded('createPasskey', () => {
        if (passkeys.has(passkey.credentialId)) {
          return CreatePasskeyResult.Duplicate;
        }
        passkeys.set(passkey.credentialId, passkey);
        return CreatePasskeyResult.Created;
      }),
    updateCounter: (userId, credentialId, expected, next, usedAt) =>
      recorded('updateCounter', () => {
        const stored = passkeys.get(credentialId);
        if (stored?.userId !== userId || stored.counter !== expected) {
          return false;
        }
        passkeys.set(credentialId, { ...stored, counter: next, lastUsedAt: usedAt });
        return true;
      }),
    deletePasskey: (userId, credentialId, keepLast) =>
      recorded('deletePasskey', () => {
        if (passkeys.get(credentialId)?.userId !== userId) {
          return DeletePasskeyResult.NotFound;
        }
        const owned = [...passkeys.values()].filter((passkey) => passkey.userId === userId);
        if (keepLast && owned.length === 1) {
          return DeletePasskeyResult.LastPasskey;
        }
        passkeys.delete(credentialId);
        return DeletePasskeyResult.Deleted;
      }),
    findUsername: (userId) =>
      recorded('findUsername', () => Option.fromUndefinedOr(usernames.get(userId))),
    ...overrides,
  });

  return { layer, passkeys, usernames, calls };
}
