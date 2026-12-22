import type { CreatePasskeyResult, NewPasskey, PasskeyStore } from '../store.ts';

/** A `PasskeyStore` in memory that keeps every promise of the port. Its content is open for tests. */
export interface MemoryPasskeyStore extends PasskeyStore {
  /** By credential ID. */
  readonly passkeys: Map<string, NewPasskey>;
  /** By user ID. */
  readonly usernames: Map<string, string>;
  createPasskey(passkey: NewPasskey): CreatePasskeyResult;
  hasAnyPasskeys(): boolean;
}

export function createMemoryPasskeyStore(): MemoryPasskeyStore {
  const passkeys = new Map<string, NewPasskey>();
  const usernames = new Map<string, string>();
  return {
    passkeys,
    usernames,
    findPasskey: (credentialId) => passkeys.get(credentialId) ?? null,
    listPasskeys: (userId) => [...passkeys.values()].filter((passkey) => passkey.userId === userId),
    createPasskey: (passkey) => {
      if (passkeys.has(passkey.credentialId)) {
        return 'duplicate';
      }
      passkeys.set(passkey.credentialId, passkey);
      return 'created';
    },
    updateCounter: (userId, credentialId, expected, next) => {
      const passkey = passkeys.get(credentialId);
      if (passkey?.userId !== userId || passkey.counter !== expected) {
        return false;
      }
      passkeys.set(credentialId, { ...passkey, counter: next });
      return true;
    },
    findUsername: (userId) => usernames.get(userId) ?? null,
    hasAnyPasskeys: () => passkeys.size > 0,
  };
}
