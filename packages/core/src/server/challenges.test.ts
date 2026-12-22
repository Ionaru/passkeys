import { getHeapStatistics, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { expect, test } from 'vitest';

import { checkChallenge, createMemoryChallengeStore, isChallengeId } from '@ionaru/passkeys/server';
import type { ChallengeEntry } from '@ionaru/passkeys/server';

type Purpose = ChallengeEntry['purpose'];

const now = 1_000_000;
const userId = 'user-1';

/** `checkChallenge` as a JavaScript caller, or a careless store, can reach it. */
const check = checkChallenge as unknown as (
  entry: unknown,
  purpose: Purpose,
  expectation: { readonly now: number; readonly userId?: string | undefined },
) => ChallengeEntry;

const createEntry = (purpose: Purpose, expiresAt: number = now + 1): ChallengeEntry => {
  const challenge = `challenge-for-${purpose}`;
  switch (purpose) {
    case 'register':
      return { purpose, challenge, expiresAt, userId, username: 'ada' };
    case 'add':
      return { purpose, challenge, expiresAt, userId };
    case 'authenticate':
      return { purpose, challenge, expiresAt };
  }
};

const createExpectation = (purpose: Purpose) => (purpose === 'add' ? { now, userId } : { now });

const without = (entry: ChallengeEntry, property: string): object =>
  Object.fromEntries(Object.entries(entry).filter(([name]) => name !== property));

const purposes: readonly Purpose[] = ['register', 'add', 'authenticate'];

test.each(purposes)('a matching %s entry that has not expired is returned as is', (purpose) => {
  const entry = createEntry(purpose);

  expect(check(entry, purpose, createExpectation(purpose))).toBe(entry);
});

test.each(purposes)('a missing entry is invalid for the %s purpose', (purpose) => {
  expect(() => check(null, purpose, createExpectation(purpose))).toThrow(
    expect.objectContaining({ _tag: 'PasskeyChallengeInvalid' }),
  );
  expect(() => check(undefined, purpose, createExpectation(purpose))).toThrow(
    expect.objectContaining({ _tag: 'PasskeyChallengeInvalid' }),
  );
});

test.each<[Purpose, Purpose]>([
  ['register', 'add'],
  ['register', 'authenticate'],
  ['add', 'register'],
  ['add', 'authenticate'],
  ['authenticate', 'register'],
  ['authenticate', 'add'],
])('a %s entry is invalid where the %s purpose is expected', (issued, expected) => {
  expect(() => check(createEntry(issued), expected, createExpectation(expected))).toThrow(
    expect.objectContaining({ _tag: 'PasskeyChallengeInvalid' }),
  );
});

test.each(purposes)('a %s entry is invalid from its expiry time on', (purpose) => {
  for (const expiresAt of [now, now - 1]) {
    expect(() =>
      check(createEntry(purpose, expiresAt), purpose, createExpectation(purpose)),
    ).toThrow(expect.objectContaining({ _tag: 'PasskeyChallengeInvalid' }));
  }
});

const carelessEntries = purposes.flatMap((purpose): [string, Purpose, object][] => [
  ['no expiry time', purpose, without(createEntry(purpose), 'expiresAt')],
  ['a NaN expiry time', purpose, { ...createEntry(purpose), expiresAt: Number.NaN }],
  ['no challenge', purpose, without(createEntry(purpose), 'challenge')],
  ['an empty challenge', purpose, { ...createEntry(purpose), challenge: '' }],
]);

test.each(carelessEntries)(
  'a stored entry with %s is invalid for the %s purpose',
  (_description, purpose, entry) => {
    expect(() => check(entry, purpose, createExpectation(purpose))).toThrow(
      expect.objectContaining({ _tag: 'PasskeyChallengeInvalid' }),
    );
  },
);

test.each<[string, string | undefined]>([
  ['another user', 'user-2'],
  ['an undefined user ID', undefined],
  ['an empty user ID', ''],
])('an add entry checked for %s is not owned', (_description, expectedUserId) => {
  expect(() => check(createEntry('add'), 'add', { now, userId: expectedUserId })).toThrow(
    expect.objectContaining({ _tag: 'PasskeyChallengeNotOwned' }),
  );
});

test('an expired add entry of another user is invalid rather than not owned', () => {
  expect(() => check(createEntry('add', now), 'add', { now, userId: 'user-2' })).toThrow(
    expect.objectContaining({ _tag: 'PasskeyChallengeInvalid' }),
  );
});

test.each([String(now + 1), BigInt(now + 1), new Date(now + 1)])(
  'an entry whose expiresAt came back from the store as %o is invalid and says why',
  (expiresAt) => {
    expect(() =>
      check({ ...createEntry('authenticate'), expiresAt }, 'authenticate', { now }),
    ).toThrow(
      expect.objectContaining({
        _tag: 'PasskeyChallengeInvalid',
        cause: expect.objectContaining({ message: expect.stringMatching(/expiresAt/) }),
      }),
    );
  },
);

test('an expired entry is invalid without a cause, because the client is at fault', () => {
  expect(() => check(createEntry('authenticate', now), 'authenticate', { now })).toThrow(
    expect.not.objectContaining({ cause: expect.anything() }),
  );
});

test('a UUID is a challenge ID', () => {
  expect(isChallengeId(crypto.randomUUID())).toBe(true);
});

test.each([
  { description: 'an empty text', value: '' },
  { description: 'the key of something else', value: 'user:ada' },
  { description: 'a path', value: '../../etc/passwd' },
  { description: 'a UUID with text before it', value: `user:${crypto.randomUUID()}` },
  { description: 'a UUID with text behind it', value: `${crypto.randomUUID()}:user` },
  { description: 'a UUID with a line break behind it', value: `${crypto.randomUUID()}\n` },
  { description: 'a UUID with one digit too many', value: `${crypto.randomUUID()}0` },
  { description: 'a UUID with a group missing', value: 'f47ac10b-58cc-4372-0e02b2c3d479' },
  { description: 'a UUID in upper case', value: 'F47AC10B-58CC-4372-A567-0E02B2C3D479' },
  { description: 'a list of one UUID', value: [crypto.randomUUID()] },
  { description: 'a number', value: 42 },
  { description: 'undefined', value: undefined },
])('Security: $description is no challenge ID', ({ value }) => {
  expect(isChallengeId(value)).toBe(false);
});

test.each(purposes)('the memory store hands out a saved %s entry only once', (purpose) => {
  const store = createMemoryChallengeStore();
  const entry = createEntry(purpose);
  store.saveChallenge('saved', entry);

  expect(store.takeChallenge('saved')).toEqual(entry);
  expect(store.takeChallenge('saved')).toBeNull();
});

test('Security: the memory store does not keep the text that a username was cut from', () => {
  setFlagsFromString('--expose-gc');
  const collectGarbage = runInNewContext('gc') as () => void;
  const store = createMemoryChallengeStore();
  const megabyte = 1_000_000;
  collectGarbage();
  const before = getHeapStatistics().used_heap_size;

  for (let index = 0; index < 100; index += 1) {
    const url = new URL(
      `https://example.com/?username=${'a'.repeat(20)}&rest=${'b'.repeat(megabyte)}`,
    );
    const username = url.searchParams.get('username') ?? '';
    store.saveChallenge(`challenge-${index}`, {
      ...createEntry('register'),
      username,
    } as ChallengeEntry);
  }
  collectGarbage();

  expect(getHeapStatistics().used_heap_size - before).toBeLessThan(10 * megabyte);
  expect(store.takeChallenge('challenge-0')).toMatchObject({ username: 'a'.repeat(20) });
});

test('a full memory store removes the oldest entry of the same purpose only', () => {
  const store = createMemoryChallengeStore({ capacityPerPurpose: 2 });
  store.saveChallenge('add-first', createEntry('add'));
  store.saveChallenge('authenticate-first', createEntry('authenticate'));
  store.saveChallenge('register-first', createEntry('register'));
  store.saveChallenge('register-second', createEntry('register'));

  store.saveChallenge('register-third', createEntry('register'));

  expect(store.takeChallenge('register-first')).toBeNull();
  expect(store.takeChallenge('register-second')).toEqual(createEntry('register'));
  expect(store.takeChallenge('register-third')).toEqual(createEntry('register'));
  expect(store.takeChallenge('add-first')).toEqual(createEntry('add'));
  expect(store.takeChallenge('authenticate-first')).toEqual(createEntry('authenticate'));
});

test('saving an entry removes the ones that have expired by then, and keeps the others', () => {
  const store = createMemoryChallengeStore();
  store.saveChallenge('expired', createEntry('authenticate', now));
  store.saveChallenge('live', createEntry('authenticate', now + 1));
  store.saveChallenge('added', createEntry('authenticate', now + 300_000));
  expect(store.takeChallenge('expired')).toBeNull();
  expect(store.takeChallenge('live')).toEqual(createEntry('authenticate', now + 1));
});

test.each([0, -1, 1.5, Number.NaN])(
  'a memory store with a capacity of %s is refused',
  (capacityPerPurpose) => {
    expect(() => createMemoryChallengeStore({ capacityPerPurpose })).toThrow(TypeError);
  },
);

test('each memory store has its own entries', () => {
  const first = createMemoryChallengeStore();
  const second = createMemoryChallengeStore();
  first.saveChallenge('saved', createEntry('authenticate'));

  expect(second.takeChallenge('saved')).toBeNull();
  expect(first.takeChallenge('saved')).toEqual(createEntry('authenticate'));
});
