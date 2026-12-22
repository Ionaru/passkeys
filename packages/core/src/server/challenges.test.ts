import { getHeapStatistics, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { expect, test } from 'vitest';

import {
  checkChallenge,
  createMemoryChallengeStore,
  isChallengeId,
  PasskeyChallengeInvalid,
  PasskeyChallengeNotOwned,
} from '@ionaru/passkeys/server';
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
  expect(() => check(null, purpose, createExpectation(purpose))).toThrow(PasskeyChallengeInvalid);
  expect(() => check(undefined, purpose, createExpectation(purpose))).toThrow(
    PasskeyChallengeInvalid,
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
    PasskeyChallengeInvalid,
  );
});

test.each(purposes)('a %s entry is invalid from its expiry time on', (purpose) => {
  for (const expiresAt of [now, now - 1]) {
    expect(() =>
      check(createEntry(purpose, expiresAt), purpose, createExpectation(purpose)),
    ).toThrow(PasskeyChallengeInvalid);
  }
});

const carelessEntries: readonly (readonly [string, Purpose, object])[] = [
  ...purposes.flatMap((purpose): (readonly [string, Purpose, object])[] => [
    ['no expiry time', purpose, without(createEntry(purpose), 'expiresAt')],
    ['an undefined expiry time', purpose, { ...createEntry(purpose), expiresAt: undefined }],
    ['a NaN expiry time', purpose, { ...createEntry(purpose), expiresAt: Number.NaN }],
    [
      'an ISO date string as expiry time',
      purpose,
      { ...createEntry(purpose), expiresAt: '2999-01-01T00:00:00.000Z' },
    ],
    ['no challenge', purpose, without(createEntry(purpose), 'challenge')],
    ['an empty challenge', purpose, { ...createEntry(purpose), challenge: '' }],
  ]),
  ['no user ID', 'register', without(createEntry('register'), 'userId')],
  ['no username', 'register', without(createEntry('register'), 'username')],
  ['no user ID', 'add', without(createEntry('add'), 'userId')],
];

test.each(carelessEntries)(
  'a stored entry with %s is invalid for the %s purpose',
  (_description, purpose, entry) => {
    expect(() => check(entry, purpose, createExpectation(purpose))).toThrow(
      PasskeyChallengeInvalid,
    );
  },
);

test.each<[string, string | undefined]>([
  ['another user', 'user-2'],
  ['an undefined user ID', undefined],
  ['an empty user ID', ''],
])('an add entry checked for %s is not owned', (_description, expectedUserId) => {
  expect(() => check(createEntry('add'), 'add', { now, userId: expectedUserId })).toThrow(
    PasskeyChallengeNotOwned,
  );
});

test('an expired add entry of another user is invalid rather than not owned', () => {
  expect(() => check(createEntry('add', now), 'add', { now, userId: 'user-2' })).toThrow(
    PasskeyChallengeInvalid,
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
  { description: 'another text', value: 'user:ada' },
  { description: 'a UUID with text before it', value: `user:${crypto.randomUUID()}` },
  { description: 'a UUID with text behind it', value: `${crypto.randomUUID()}:user` },
  { description: 'a list of one UUID', value: [crypto.randomUUID()] },
  { description: 'undefined', value: undefined },
])('Security: $description is no challenge ID', ({ value }) => {
  expect(isChallengeId(value)).toBe(false);
});

test.each(purposes)('the memory store hands out a saved %s entry only once', (purpose) => {
  const store = createMemoryChallengeStore({ now: () => now });
  const entry = createEntry(purpose);
  store.saveChallenge('saved', entry);

  expect(store.takeChallenge('saved')).toEqual(entry);
  expect(store.takeChallenge('saved')).toBeNull();
});

test('Security: the memory store does not keep the text that a username was cut from', () => {
  setFlagsFromString('--expose-gc');
  const collectGarbage = runInNewContext('gc') as () => void;
  const store = createMemoryChallengeStore({ now: () => now });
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

test('the memory store answers null for an unknown challenge ID', () => {
  const store = createMemoryChallengeStore();

  expect(store.takeChallenge('unknown')).toBeNull();
});

test('the memory store hands out an entry until just before its expiry time', () => {
  let time = now;
  const store = createMemoryChallengeStore({ now: () => time });
  const entry = createEntry('authenticate', now + 1000);
  store.saveChallenge('saved', entry);

  time = now + 999;

  expect(store.takeChallenge('saved')).toEqual(entry);
});

test.each([1000, 1001])(
  'the memory store answers null %s milliseconds after saving an entry that lives 1000',
  (age) => {
    let time = now;
    const store = createMemoryChallengeStore({ now: () => time });
    store.saveChallenge('saved', createEntry('authenticate', now + 1000));

    time = now + age;

    expect(store.takeChallenge('saved')).toBeNull();
  },
);

test('a full memory store removes the oldest entry of the same purpose only', () => {
  const store = createMemoryChallengeStore({ capacityPerPurpose: 2, now: () => now });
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

test('saving under an existing ID replaces the entry without using more capacity', () => {
  const store = createMemoryChallengeStore({ capacityPerPurpose: 2, now: () => now });
  store.saveChallenge('first', createEntry('register'));
  store.saveChallenge('second', createEntry('register'));
  const replacement: ChallengeEntry = { ...createEntry('register'), challenge: 'replacement' };

  store.saveChallenge('second', replacement);

  expect(store.takeChallenge('first')).toEqual(createEntry('register'));
  expect(store.takeChallenge('second')).toEqual(replacement);
  expect(store.takeChallenge('second')).toBeNull();
});

test('saving under an existing ID with another purpose replaces the entry', () => {
  const store = createMemoryChallengeStore({ capacityPerPurpose: 2, now: () => now });
  store.saveChallenge('moved', createEntry('register'));
  store.saveChallenge('moved', createEntry('authenticate'));

  store.saveChallenge('register-first', createEntry('register'));
  store.saveChallenge('register-second', createEntry('register'));

  expect(store.takeChallenge('moved')).toEqual(createEntry('authenticate'));
  expect(store.takeChallenge('moved')).toBeNull();
  expect(store.takeChallenge('register-first')).toEqual(createEntry('register'));
  expect(store.takeChallenge('register-second')).toEqual(createEntry('register'));
});

test('expired entries do not take up capacity when another one is saved', () => {
  let time = now;
  const store = createMemoryChallengeStore({ capacityPerPurpose: 2, now: () => time });
  const oldest = createEntry('authenticate', now + 10_000);
  const newest = createEntry('authenticate', now + 10_000);
  store.saveChallenge('oldest', oldest);
  store.saveChallenge('short-lived', createEntry('authenticate', now + 1000));

  time = now + 2000;
  store.saveChallenge('newest', newest);

  expect(store.takeChallenge('oldest')).toEqual(oldest);
  expect(store.takeChallenge('newest')).toEqual(newest);
});

test('entries of a full store are searched again once another one has expired', () => {
  let time = now;
  const store = createMemoryChallengeStore({ capacityPerPurpose: 3, now: () => time });
  const oldest = createEntry('authenticate', now + 10_000);
  store.saveChallenge('oldest', oldest);
  store.saveChallenge('first-expired', createEntry('authenticate', now + 1000));
  store.saveChallenge('second-expired', createEntry('authenticate', now + 3000));

  time = now + 2000;
  store.saveChallenge('third', createEntry('authenticate', now + 10_000));
  time = now + 4000;
  store.saveChallenge('fourth', createEntry('authenticate', now + 10_000));

  expect(store.takeChallenge('oldest')).toEqual(oldest);
  expect(store.takeChallenge('third')).not.toBeNull();
  expect(store.takeChallenge('fourth')).not.toBeNull();
});

test('an entry that expires at the moment of a save does not take up capacity', () => {
  let time = now;
  const store = createMemoryChallengeStore({ capacityPerPurpose: 2, now: () => time });
  const live = createEntry('authenticate', now + 10_000);
  const added = createEntry('authenticate', now + 10_000);
  store.saveChallenge('live', live);
  store.saveChallenge('expired', createEntry('authenticate', now + 1000));

  time = now + 1000;
  store.saveChallenge('new', added);

  expect(store.takeChallenge('live')).toEqual(live);
  expect(store.takeChallenge('new')).toEqual(added);
});

test.each([0, -1, 1.5, Number.NaN])(
  'a memory store with a capacity of %s is refused',
  (capacityPerPurpose) => {
    expect(() => createMemoryChallengeStore({ capacityPerPurpose })).toThrow(TypeError);
  },
);

test('each memory store has its own entries', () => {
  const first = createMemoryChallengeStore({ now: () => now });
  const second = createMemoryChallengeStore({ now: () => now });
  first.saveChallenge('saved', createEntry('authenticate'));

  expect(second.takeChallenge('saved')).toBeNull();
  expect(first.takeChallenge('saved')).toEqual(createEntry('authenticate'));
});
