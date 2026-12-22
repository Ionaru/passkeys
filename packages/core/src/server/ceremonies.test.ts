import { afterEach, expect, test, vi } from 'vitest';

import type { AuthenticationResponse, RegistrationResponse } from '@ionaru/passkeys/api';
import {
  createMemoryChallengeStore,
  createPasskeyCeremonies,
  createRegistrationOptions,
  PasskeyAlreadyRegistered,
  PasskeyError,
  userHandleFromUserId,
  verifyRegistration,
} from '@ionaru/passkeys/server';
import type {
  ChallengeEntry,
  ChallengeStore,
  NewPasskey,
  PasskeyStore,
  RelyingPartyConfig,
} from '@ionaru/passkeys/server';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';
import type { SoftCredential } from '@ionaru/passkeys/testing';

import { createMemoryPasskeyStore } from './test-support/memory-passkey-store.ts';

const config: RelyingPartyConfig = {
  rpId: 'example.com',
  rpName: 'Example',
  expectedOrigin: 'https://example.com',
};
const appOrigin = 'https://app.example.com';
const userId = 'user-1';
const username = 'ada';
const otherUserId = 'user-2';
const chosenCredentialId = 'AAECAwQFBgcICQoLDA0ODw';
const startTime = Date.parse('2030-01-01T00:00:00.000Z');
const fiveMinutes = 300_000;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const base64URLPattern = /^[A-Za-z0-9_-]+$/;

type Ceremony = 'register' | 'add' | 'authenticate';

const ceremonyNames: readonly Ceremony[] = ['register', 'add', 'authenticate'];

afterEach(() => {
  vi.useRealTimers();
});

const freezeTime = (): void => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(startTime);
};

const createAuthenticator = () =>
  createSoftAuthenticator({ origin: 'https://example.com', rpId: 'example.com' });

/** Registers a passkey with the authenticator and puts it straight into the store. */
const enroll = async (
  authenticator: ReturnType<typeof createAuthenticator>,
  store: PasskeyStore,
  owner: string,
): Promise<{ readonly credential: SoftCredential; readonly passkey: NewPasskey }> => {
  const options = await createRegistrationOptions(config, { userId: owner, username });
  const { response, credential } = await authenticator.register(options);
  const verified = await verifyRegistration(config, {
    response,
    expectedChallenge: options.challenge,
    userId: owner,
  });
  const passkey: NewPasskey = { userId: owner, ...verified };
  await store.createPasskey(passkey);
  return { credential, passkey };
};

/** Ceremonies for a site where `user-1` already has one passkey, with every port method spied on. */
const createWorld = async (
  settings: {
    readonly challenges?: ChallengeStore;
    readonly configuration?: Partial<RelyingPartyConfig>;
  } = {},
) => {
  const memory = createMemoryPasskeyStore();
  memory.usernames.set(userId, username);
  memory.usernames.set(otherUserId, 'grace');
  const authenticator = createAuthenticator();
  const { credential, passkey } = await enroll(authenticator, memory, userId);

  const store: Required<PasskeyStore> = memory;
  const challenges: ChallengeStore = settings.challenges ?? createMemoryChallengeStore();
  const spies = {
    saveChallenge: vi.spyOn(challenges, 'saveChallenge'),
    takeChallenge: vi.spyOn(challenges, 'takeChallenge'),
    findPasskey: vi.spyOn(store, 'findPasskey'),
    listPasskeys: vi.spyOn(store, 'listPasskeys'),
    createPasskey: vi.spyOn(store, 'createPasskey'),
    updateCounter: vi.spyOn(store, 'updateCounter'),
    findUsername: vi.spyOn(store, 'findUsername'),
    hasAnyPasskeys: vi.spyOn(store, 'hasAnyPasskeys'),
  };
  const ceremonies = createPasskeyCeremonies({
    ...config,
    ...settings.configuration,
    store,
    challenges,
  });

  return { authenticator, credential, passkey, memory, store, challenges, spies, ceremonies };
};

type World = Awaited<ReturnType<typeof createWorld>>;

const begin = async (
  world: World,
  ceremony: Ceremony,
): Promise<{ readonly challengeId: string; readonly challenge: string }> => {
  const started =
    ceremony === 'register'
      ? await world.ceremonies.beginRegistration({ userId, username })
      : ceremony === 'add'
        ? await world.ceremonies.beginAddPasskey(userId)
        : await world.ceremonies.beginAuthentication();
  return { challengeId: started.challengeId, challenge: started.options.challenge };
};

/** A genuine response for the given ceremony and challenge, whatever the challenge was issued for. */
const respond = async (
  world: World,
  ceremony: Ceremony,
  challenge: string,
  origin?: string,
): Promise<RegistrationResponse | AuthenticationResponse> => {
  const overrides = origin === undefined ? {} : { origin };
  if (ceremony === 'authenticate') {
    return world.authenticator.authenticate({ challenge }, world.credential, overrides);
  }
  const creationOptions = { challenge, user: { id: userHandleFromUserId(userId) } };
  const { response } = await world.authenticator.register(creationOptions, overrides);
  return response;
};

const finish = async (
  world: World,
  ceremony: Ceremony,
  attempt: {
    readonly challengeId: string;
    readonly response: unknown;
    readonly expectedOrigin?: string;
    readonly signedInUserId?: string;
  },
): Promise<unknown> => {
  const { challengeId, response, signedInUserId = userId, expectedOrigin } = attempt;
  const origin = expectedOrigin === undefined ? {} : { expectedOrigin };
  switch (ceremony) {
    case 'register':
      return world.ceremonies.finishRegistration({
        challengeId,
        response: response as RegistrationResponse,
        ...origin,
      });
    case 'add':
      return world.ceremonies.finishAddPasskey({
        challengeId,
        response: response as RegistrationResponse,
        userId: signedInUserId,
        ...origin,
      });
    case 'authenticate':
      return world.ceremonies.finishAuthentication({
        challengeId,
        response: response as AuthenticationResponse,
        ...origin,
      });
  }
};

/** Begins a ceremony and builds its genuine response, ready to finish. */
const prepare = async (world: World, ceremony: Ceremony, origin?: string) => {
  const { challengeId, challenge } = await begin(world, ceremony);
  const response = await respond(world, ceremony, challenge, origin);
  return { challengeId, response };
};

const rejectionOf = (attempt: Promise<unknown>): Promise<unknown> =>
  attempt.then(
    () => {
      throw new Error('Expected a rejection, but the promise resolved');
    },
    (error: unknown) => error,
  );

/** A challenge store that hands entries back however old they are. */
const createCarelessChallengeStore = (): ChallengeStore => {
  const entries = new Map<string, ChallengeEntry>();
  return {
    saveChallenge: (challengeId, entry) => {
      entries.set(challengeId, entry);
    },
    takeChallenge: (challengeId) => {
      const entry = entries.get(challengeId) ?? null;
      entries.delete(challengeId);
      return entry;
    },
  };
};

test('beginning a registration saves a register challenge that lives five minutes', async () => {
  freezeTime();
  const world = await createWorld();

  const { challengeId, options } = await world.ceremonies.beginRegistration({ userId, username });

  expect(challengeId).toMatch(uuidPattern);
  expect(world.spies.saveChallenge.mock.calls).toEqual([
    [
      challengeId,
      {
        purpose: 'register',
        challenge: options.challenge,
        userId,
        username,
        expiresAt: startTime + fiveMinutes,
      },
    ],
  ]);
  expect(world.spies.findPasskey).not.toHaveBeenCalled();
  expect(world.spies.listPasskeys).not.toHaveBeenCalled();
  expect(world.spies.createPasskey).not.toHaveBeenCalled();
  expect(world.spies.updateCounter).not.toHaveBeenCalled();
  expect(world.spies.findUsername).not.toHaveBeenCalled();
  expect(world.spies.hasAnyPasskeys).not.toHaveBeenCalled();
});

test('every registration gets its own challenge ID', async () => {
  const world = await createWorld();

  const first = await world.ceremonies.beginRegistration({ userId, username });
  const second = await world.ceremonies.beginRegistration({ userId, username });

  expect(second.challengeId).not.toBe(first.challengeId);
});

test('beginning to add a passkey saves an add challenge for the signed-in user', async () => {
  freezeTime();
  const world = await createWorld();
  await enroll(world.authenticator, world.memory, otherUserId);

  const { challengeId, options } = await world.ceremonies.beginAddPasskey(userId);

  expect(world.spies.saveChallenge.mock.calls).toEqual([
    [
      challengeId,
      { purpose: 'add', challenge: options.challenge, userId, expiresAt: startTime + fiveMinutes },
    ],
  ]);
  expect(world.spies.findUsername).toHaveBeenCalledWith(userId);
  expect(options.user.name).toBe(username);
  expect(world.spies.listPasskeys).toHaveBeenCalledWith(userId);
  expect(options.excludeCredentials?.map((excluded) => excluded.id)).toEqual([world.credential.id]);
});

test('beginning to add a passkey for an unknown user is a server fault that saves nothing', async () => {
  const world = await createWorld();

  const error = await rejectionOf(world.ceremonies.beginAddPasskey('nobody'));

  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(PasskeyError);
  expect(world.spies.saveChallenge).not.toHaveBeenCalled();
});

test('beginning a sign-in saves an authenticate challenge', async () => {
  freezeTime();
  const world = await createWorld();

  const { challengeId, options } = await world.ceremonies.beginAuthentication();

  expect(world.spies.saveChallenge.mock.calls).toEqual([
    [
      challengeId,
      {
        purpose: 'authenticate',
        challenge: options.challenge,
        expiresAt: startTime + fiveMinutes,
      },
    ],
  ]);
});

test('beginning a sign-in while no passkey exists is refused and saves nothing', async () => {
  const world = await createWorld();
  world.memory.passkeys.clear();

  await expect(world.ceremonies.beginAuthentication()).rejects.toMatchObject({
    _tag: 'PasskeyNoneRegistered',
  });
  expect(world.spies.saveChallenge).not.toHaveBeenCalled();
});

test('a sign-in can begin on an empty store that cannot tell whether passkeys exist', async () => {
  const store: PasskeyStore = createMemoryPasskeyStore();
  delete store.hasAnyPasskeys;
  const ceremonies = createPasskeyCeremonies({
    ...config,
    store,
    challenges: createMemoryChallengeStore(),
  });

  const { options } = await ceremonies.beginAuthentication();

  expect(options.challenge).not.toBe('');
});

test.each(ceremonyNames)('a %s challenge can be finished only once', async (ceremony) => {
  const world = await createWorld();
  const attempt = await prepare(world, ceremony);
  await finish(world, ceremony, attempt);

  await expect(finish(world, ceremony, attempt)).rejects.toMatchObject({
    _tag: 'PasskeyChallengeInvalid',
  });
});

test.each(ceremonyNames)('a failed %s verification uses the challenge up', async (ceremony) => {
  const world = await createWorld();
  const { challengeId, challenge } = await begin(world, ceremony);
  const wrong = await respond(world, ceremony, challenge, 'https://evil.example');
  const genuine = await respond(world, ceremony, challenge);

  await expect(finish(world, ceremony, { challengeId, response: wrong })).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
  await expect(finish(world, ceremony, { challengeId, response: genuine })).rejects.toMatchObject({
    _tag: 'PasskeyChallengeInvalid',
  });
});

test.each<[Ceremony, Ceremony]>([
  ['register', 'add'],
  ['register', 'authenticate'],
  ['add', 'register'],
  ['add', 'authenticate'],
  ['authenticate', 'register'],
  ['authenticate', 'add'],
])(
  'a challenge issued to %s is refused and used up when finishing %s',
  async (issued, finishing) => {
    const world = await createWorld();
    const { challengeId, challenge } = await begin(world, issued);
    const response = await respond(world, finishing, challenge);

    await expect(finish(world, finishing, { challengeId, response })).rejects.toMatchObject({
      _tag: 'PasskeyChallengeInvalid',
    });
    expect(await world.challenges.takeChallenge(challengeId)).toBeNull();
    expect(world.spies.createPasskey).not.toHaveBeenCalled();
    expect(world.spies.updateCounter).not.toHaveBeenCalled();
  },
);

test.each(ceremonyNames)(
  'finishing %s with an unknown challenge ID is refused',
  async (ceremony) => {
    const world = await createWorld();
    const { response } = await prepare(world, ceremony);

    await expect(
      finish(world, ceremony, { challengeId: 'unknown', response }),
    ).rejects.toMatchObject({ _tag: 'PasskeyChallengeInvalid' });
  },
);

const unusableChallengeIds: readonly (readonly [string, unknown])[] = [
  ['empty', ''],
  ['undefined', undefined],
  ['a number', 42],
  ['an array', ['unknown']],
  ['the key of something else', 'user:ada'],
  ['a path', '../../etc/passwd'],
  ['a UUID with something behind it', `${crypto.randomUUID()}:user`],
  ['a UUID with a line break behind it', `${crypto.randomUUID()}\n`],
  ['a UUID with a key prefix before it', `user:${crypto.randomUUID()}`],
  ['a UUID with one digit too many', `${crypto.randomUUID()}0`],
  ['a UUID with a group missing', 'f47ac10b-58cc-4372-0e02b2c3d479'],
  ['a UUID in upper case', 'F47AC10B-58CC-4372-A567-0E02B2C3D479'],
];

test.each(
  ceremonyNames.flatMap((ceremony) =>
    unusableChallengeIds.map(
      ([description, challengeId]) => [ceremony, description, challengeId] as const,
    ),
  ),
)(
  'finishing %s with a challenge ID that is %s is refused without asking the store',
  async (ceremony, _description, challengeId) => {
    const world = await createWorld();
    const { response } = await prepare(world, ceremony);

    await expect(
      finish(world, ceremony, { challengeId: challengeId as string, response }),
    ).rejects.toMatchObject({ _tag: 'PasskeyChallengeInvalid' });
    expect(world.spies.takeChallenge).not.toHaveBeenCalled();
  },
);

test.each(ceremonyNames)(
  'finishing %s with a well-formed challenge ID looks it up in the store',
  async (ceremony) => {
    const world = await createWorld();
    const { response } = await prepare(world, ceremony);
    const challengeId = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

    await expect(finish(world, ceremony, { challengeId, response })).rejects.toMatchObject({
      _tag: 'PasskeyChallengeInvalid',
    });
    expect(world.spies.takeChallenge.mock.calls).toEqual([[challengeId]]);
  },
);

test.each(ceremonyNames)('a %s challenge has expired after five minutes', async (ceremony) => {
  freezeTime();
  const world = await createWorld();
  const attempt = await prepare(world, ceremony);

  vi.setSystemTime(startTime + fiveMinutes);

  await expect(finish(world, ceremony, attempt)).rejects.toMatchObject({
    _tag: 'PasskeyChallengeInvalid',
  });
});

test.each(ceremonyNames)(
  'an expired %s challenge is refused although the store still returns it',
  async (ceremony) => {
    freezeTime();
    const world = await createWorld({ challenges: createCarelessChallengeStore() });
    const attempt = await prepare(world, ceremony);

    vi.setSystemTime(startTime + fiveMinutes);

    await expect(finish(world, ceremony, attempt)).rejects.toMatchObject({
      _tag: 'PasskeyChallengeInvalid',
    });
  },
);

test.each(ceremonyNames)(
  'a %s challenge that expires while the store is still answering is refused',
  async (ceremony) => {
    freezeTime();
    const careless = createCarelessChallengeStore();
    const world = await createWorld({
      challenges: {
        saveChallenge: careless.saveChallenge,
        takeChallenge: async (challengeId) => {
          const entry = await careless.takeChallenge(challengeId);
          vi.setSystemTime(startTime + fiveMinutes);
          return entry;
        },
      },
    });
    const attempt = await prepare(world, ceremony);

    await expect(finish(world, ceremony, attempt)).rejects.toMatchObject({
      _tag: 'PasskeyChallengeInvalid',
    });
  },
);

test.each(ceremonyNames)(
  'a %s response from the origin given in the call verifies',
  async (ceremony) => {
    const world = await createWorld();
    const attempt = await prepare(world, ceremony, appOrigin);

    await expect(
      finish(world, ceremony, { ...attempt, expectedOrigin: appOrigin }),
    ).resolves.toBeDefined();
  },
);

test.each(ceremonyNames)(
  'a %s response from another origin fails without an origin in the call',
  async (ceremony) => {
    const world = await createWorld();
    const attempt = await prepare(world, ceremony, appOrigin);

    await expect(finish(world, ceremony, attempt)).rejects.toMatchObject({
      _tag: 'PasskeyVerificationFailed',
    });
  },
);

test.each(ceremonyNames)(
  'the origin in the call replaces the configured one when finishing %s',
  async (ceremony) => {
    const world = await createWorld();
    const attempt = await prepare(world, ceremony);

    await expect(
      finish(world, ceremony, { ...attempt, expectedOrigin: appOrigin }),
    ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  },
);

test.each(ceremonyNames)(
  'an origin in the call keeps the other settings when finishing %s',
  async (ceremony) => {
    const topOrigin = 'https://partner.example';
    const world = await createWorld({
      configuration: { userVerification: 'preferred', expectedTopOrigin: topOrigin },
    });
    const { challengeId, challenge } = await begin(world, ceremony);
    const overrides = { origin: appOrigin, crossOrigin: true, topOrigin };
    const creationOptions = { challenge, user: { id: userHandleFromUserId(userId) } };
    // User present but not verified; a registration also carries attested data.
    const response =
      ceremony === 'authenticate'
        ? await world.authenticator.authenticate({ challenge }, world.credential, {
            ...overrides,
            flags: 0x01,
          })
        : (await world.authenticator.register(creationOptions, { ...overrides, flags: 0x41 }))
            .response;

    await expect(
      finish(world, ceremony, { challengeId, response, expectedOrigin: appOrigin }),
    ).resolves.toMatchObject({ userVerified: false });
  },
);

const malformedOrigins = [
  'app.example.com',
  'https://app.example.com/',
  'https://App.example.com',
  '',
];

test.each(
  ceremonyNames.flatMap((ceremony) =>
    malformedOrigins.map((expectedOrigin) => [ceremony, expectedOrigin] as const),
  ),
)(
  'finishing %s with the malformed origin "%s" throws TypeError and keeps the challenge',
  async (ceremony, expectedOrigin) => {
    const world = await createWorld();
    const attempt = await prepare(world, ceremony);

    await expect(finish(world, ceremony, { ...attempt, expectedOrigin })).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(finish(world, ceremony, attempt)).resolves.toBeDefined();
  },
);

test('finishing a registration returns the pending account and credential without storing', async () => {
  const world = await createWorld();
  const { challengeId, options } = await world.ceremonies.beginRegistration({ userId, username });
  const { response, credential } = await world.authenticator.register(options);

  const registered = await world.ceremonies.finishRegistration({ challengeId, response });

  expect(registered).toEqual({
    pendingUserId: userId,
    username,
    credentialId: credential.id,
    publicKey: expect.stringMatching(base64URLPattern),
    counter: 0,
    transports: [],
    userHandle: 'dXNlci0x',
    backedUp: false,
    userVerified: true,
  });
  expect(world.spies.createPasskey).not.toHaveBeenCalled();
});

test.each([userId, otherUserId])(
  'registering a credential ID that %s already has is refused',
  async (owner) => {
    const world = await createWorld();
    world.memory.passkeys.set(chosenCredentialId, {
      ...world.passkey,
      userId: owner,
      credentialId: chosenCredentialId,
    });
    const { challengeId, options } = await world.ceremonies.beginRegistration({
      userId: 'user-3',
      username: 'linus',
    });
    const { response } = await world.authenticator.register(options, {
      credentialId: chosenCredentialId,
    });

    await expect(
      world.ceremonies.finishRegistration({ challengeId, response }),
    ).rejects.toBeInstanceOf(PasskeyAlreadyRegistered);
  },
);

test('finishing to add a passkey stores exactly the returned passkey for the user', async () => {
  const world = await createWorld();
  const { challengeId, options } = await world.ceremonies.beginAddPasskey(userId);
  const { response, credential } = await world.authenticator.register(options);

  const added = await world.ceremonies.finishAddPasskey({ challengeId, response, userId });

  expect(added).toEqual({
    userId,
    credentialId: credential.id,
    publicKey: expect.stringMatching(base64URLPattern),
    counter: 0,
    transports: [],
    userHandle: 'dXNlci0x',
    backedUp: false,
    userVerified: true,
  });
  expect(world.spies.createPasskey.mock.calls).toEqual([[added]]);
});

test('another signed-in user cannot finish adding a passkey', async () => {
  const world = await createWorld();
  const attempt = await prepare(world, 'add');

  await expect(
    finish(world, 'add', { ...attempt, signedInUserId: otherUserId }),
  ).rejects.toMatchObject({ _tag: 'PasskeyChallengeNotOwned' });
  expect(world.spies.createPasskey).not.toHaveBeenCalled();
});

test.each([userId, otherUserId])(
  'adding a credential ID that %s already has is refused without storing',
  async (owner) => {
    const world = await createWorld();
    const existing = { ...world.passkey, userId: owner, credentialId: chosenCredentialId };
    world.memory.passkeys.set(chosenCredentialId, existing);
    const { challengeId, options } = await world.ceremonies.beginAddPasskey(userId);
    const { response } = await world.authenticator.register(options, {
      credentialId: chosenCredentialId,
    });

    await expect(
      world.ceremonies.finishAddPasskey({ challengeId, response, userId }),
    ).rejects.toBeInstanceOf(PasskeyAlreadyRegistered);
    expect(world.spies.createPasskey).not.toHaveBeenCalled();
    expect(world.memory.passkeys.get(chosenCredentialId)).toEqual(existing);
  },
);

test('a duplicate that only the insert notices is refused with a cause', async () => {
  const world = await createWorld();
  world.spies.findPasskey.mockReturnValue(null);
  world.spies.createPasskey.mockReturnValue('duplicate');
  const attempt = await prepare(world, 'add');

  const error = await rejectionOf(finish(world, 'add', attempt));

  expect(error).toBeInstanceOf(PasskeyAlreadyRegistered);
  expect((error as Error).cause).toBeDefined();
});

test.each([undefined, null, true, 'ok'])(
  'a store that answers %s to createPasskey is a server fault',
  async (answer) => {
    const world = await createWorld();
    world.spies.createPasskey.mockReturnValue(answer as unknown as 'created');
    const attempt = await prepare(world, 'add');

    const error = await rejectionOf(finish(world, 'add', attempt));

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PasskeyError);
  },
);

test('a sign-in returns the stored passkey with the new counter and updates it once', async () => {
  const world = await createWorld();
  const stored = { ...world.passkey, counter: 4 };
  world.memory.passkeys.set(stored.credentialId, stored);
  const { challengeId, options } = await world.ceremonies.beginAuthentication();
  const response = await world.authenticator.authenticate(options, world.credential, {
    counter: 9,
  });

  const signedIn = await world.ceremonies.finishAuthentication({ challengeId, response });

  expect(signedIn).toEqual({
    passkey: { ...stored, counter: 9 },
    userVerified: true,
    backedUp: false,
  });
  expect(world.spies.updateCounter.mock.calls).toEqual([[userId, stored.credentialId, 4, 9]]);
});

test('a sign-in reports a backed up passkey and a user who was not verified', async () => {
  const world = await createWorld({ configuration: { userVerification: 'preferred' } });
  const { challengeId, options } = await world.ceremonies.beginAuthentication();
  // User present, backup eligible and backed up.
  const response = await world.authenticator.authenticate(options, world.credential, {
    flags: 0x19,
  });

  const signedIn = await world.ceremonies.finishAuthentication({ challengeId, response });

  expect(signedIn.userVerified).toBe(false);
  expect(signedIn.backedUp).toBe(true);
});

test.each([undefined, null, 0, 1])(
  'a store that answers %s to updateCounter is a server fault',
  async (answer) => {
    const world = await createWorld();
    world.spies.updateCounter.mockReturnValue(answer as unknown as boolean);
    const { challengeId, options } = await world.ceremonies.beginAuthentication();
    const response = await world.authenticator.authenticate(options, world.credential);

    const error = await rejectionOf(
      world.ceremonies.finishAuthentication({ challengeId, response }),
    );

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PasskeyError);
  },
);

test('a counter update that matches nothing fails the sign-in with a cause', async () => {
  const world = await createWorld();
  world.spies.updateCounter.mockReturnValue(false);
  const attempt = await prepare(world, 'authenticate');

  const error = await rejectionOf(finish(world, 'authenticate', attempt));

  expect(error).toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  expect((error as Error).cause).toBeDefined();
});

test('a credential ID that moves to another account during a sign-in fails it and stays unchanged', async () => {
  const world = await createWorld();
  const moved = { ...world.passkey, userId: otherUserId };
  world.spies.findPasskey.mockImplementation(() => {
    // The owner removes the passkey and someone else registers its ID, right after this lookup.
    world.memory.passkeys.set(moved.credentialId, moved);
    return world.passkey;
  });
  const { challengeId, options } = await world.ceremonies.beginAuthentication();
  const response = await world.authenticator.authenticate(options, world.credential, {
    counter: world.passkey.counter + 1,
  });

  await expect(
    world.ceremonies.finishAuthentication({ challengeId, response }),
  ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });

  expect([...world.memory.passkeys.values()]).toEqual([moved]);
});

test('of two concurrent sign-ins with the same counter exactly one succeeds', async () => {
  const world = await createWorld();
  const attempts = [];
  for (let index = 0; index < 2; index += 1) {
    const { challengeId, options } = await world.ceremonies.beginAuthentication();
    const response = await world.authenticator.authenticate(options, world.credential, {
      counter: 1,
    });
    attempts.push({ challengeId, response });
  }

  const outcomes = await Promise.allSettled(
    attempts.map((attempt) => world.ceremonies.finishAuthentication(attempt)),
  );

  expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
  const refusals = outcomes.flatMap((outcome) =>
    outcome.status === 'rejected' ? [outcome.reason as unknown] : [],
  );
  expect(refusals).toHaveLength(1);
  expect(refusals[0]).toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  expect(world.memory.passkeys.get(world.credential.id)?.counter).toBe(1);
});

test('a synced passkey that always signs counter zero keeps signing in', async () => {
  const world = await createWorld();

  for (let index = 0; index < 3; index += 1) {
    const { challengeId, options } = await world.ceremonies.beginAuthentication();
    const response = await world.authenticator.authenticate(options, world.credential, {
      counter: 0,
    });

    await expect(
      world.ceremonies.finishAuthentication({ challengeId, response }),
    ).resolves.toMatchObject({ passkey: { counter: 0 } });
  }

  const expectedCall = [userId, world.credential.id, 0, 0];
  expect(world.spies.updateCounter.mock.calls).toEqual([expectedCall, expectedCall, expectedCall]);
});

test.each<[string, (genuine: object) => unknown]>([
  ['has no id', (genuine) => ({ ...genuine, id: undefined })],
  ['has an empty id', (genuine) => ({ ...genuine, id: '' })],
  ['has a number as id', (genuine) => ({ ...genuine, id: 42 })],
  ['is an empty object', () => ({})],
  ['is null', () => null],
  ['is undefined', () => undefined],
  ['is a string', () => 'response'],
  ['is a number', () => 42],
])('a sign-in response that %s is missing the credential ID', async (_description, change) => {
  const world = await createWorld();
  const { challengeId, response } = await prepare(world, 'authenticate');

  await expect(
    finish(world, 'authenticate', { challengeId, response: change(response) }),
  ).rejects.toMatchObject({ _tag: 'PasskeyMissingCredentialId' });
  expect(await world.challenges.takeChallenge(challengeId)).toBeNull();
});

test.each([
  ['that no passkey has', 'AAAA'],
  ['of the longest possible length that no passkey has', 'A'.repeat(1364)],
])('a sign-in with a credential ID %s is unknown', async (_description, id) => {
  const world = await createWorld();
  const { challengeId, response } = await prepare(world, 'authenticate');

  await expect(
    finish(world, 'authenticate', { challengeId, response: { ...response, id, rawId: id } }),
  ).rejects.toMatchObject({ _tag: 'PasskeyUnknownCredential' });
  expect(world.spies.findPasskey).toHaveBeenCalledWith(id);
  expect(await world.challenges.takeChallenge(challengeId)).toBeNull();
});

test.each([
  ['with a plus sign', 'AA+A'],
  ['with padding', 'AAA='],
  ['with a space', 'AA A'],
  ['longer than 1364 characters', 'A'.repeat(1366)],
])(
  'a sign-in with a credential ID %s is unknown without asking the store',
  async (_description, id) => {
    const world = await createWorld();
    const { challengeId, response } = await prepare(world, 'authenticate');

    await expect(
      finish(world, 'authenticate', { challengeId, response: { ...response, id, rawId: id } }),
    ).rejects.toMatchObject({ _tag: 'PasskeyUnknownCredential' });
    expect(world.spies.findPasskey).not.toHaveBeenCalled();
    expect(await world.challenges.takeChallenge(challengeId)).toBeNull();
  },
);

test.each([userId, otherUserId])(
  'a genuine response never signs in as another passkey, one of %s',
  async (owner) => {
    const world = await createWorld();
    const other = await enroll(world.authenticator, world.memory, owner);
    const { challengeId, response } = await prepare(world, 'authenticate');
    const forged = { ...response, id: other.credential.id, rawId: other.credential.id };

    await expect(
      finish(world, 'authenticate', { challengeId, response: forged }),
    ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
    expect(world.memory.passkeys.get(world.credential.id)?.counter).toBe(0);
    expect(world.memory.passkeys.get(other.credential.id)?.counter).toBe(0);
  },
);

type Failure = () => Promise<never>;

/** Gets everything ready and returns the one call that is expected to reach the broken method. */
type Operation = (world: World) => Promise<() => Promise<unknown>>;

const beginning =
  (ceremony: Ceremony): Operation =>
  async (world) =>
  () =>
    begin(world, ceremony);

const finishing =
  (ceremony: Ceremony): Operation =>
  async (world) => {
    const attempt = await prepare(world, ceremony);
    return () => finish(world, ceremony, attempt);
  };

const storeCalls: readonly (readonly [
  string,
  string,
  Operation,
  (world: World, failure: Failure) => void,
])[] = [
  ...(
    [
      ['beginRegistration', beginning('register')],
      ['beginAddPasskey', beginning('add')],
      ['beginAuthentication', beginning('authenticate')],
    ] as const
  ).map(
    ([name, operation]) =>
      [
        'saveChallenge',
        name,
        operation,
        (world: World, failure: Failure) => {
          world.spies.saveChallenge.mockImplementation(failure);
        },
      ] as const,
  ),
  ...(
    [
      ['finishRegistration', finishing('register')],
      ['finishAddPasskey', finishing('add')],
      ['finishAuthentication', finishing('authenticate')],
    ] as const
  ).flatMap(([name, operation]) => [
    [
      'takeChallenge',
      name,
      operation,
      (world: World, failure: Failure) => {
        world.spies.takeChallenge.mockImplementation(failure);
      },
    ] as const,
    [
      'findPasskey',
      name,
      operation,
      (world: World, failure: Failure) => {
        world.spies.findPasskey.mockImplementation(failure);
      },
    ] as const,
  ]),
  [
    'listPasskeys',
    'beginAddPasskey',
    beginning('add'),
    (world, failure) => {
      world.spies.listPasskeys.mockImplementation(failure);
    },
  ],
  [
    'findUsername',
    'beginAddPasskey',
    beginning('add'),
    (world, failure) => {
      world.spies.findUsername.mockImplementation(failure);
    },
  ],
  [
    'hasAnyPasskeys',
    'beginAuthentication',
    beginning('authenticate'),
    (world, failure) => {
      world.spies.hasAnyPasskeys.mockImplementation(failure);
    },
  ],
  [
    'createPasskey',
    'finishAddPasskey',
    finishing('add'),
    (world, failure) => {
      world.spies.createPasskey.mockImplementation(failure);
    },
  ],
  [
    'updateCounter',
    'finishAuthentication',
    finishing('authenticate'),
    (world, failure) => {
      world.spies.updateCounter.mockImplementation(failure);
    },
  ],
];

test.each(storeCalls)(
  'an error thrown by %s during %s is passed on unchanged',
  async (_method, _name, operation, breakStore) => {
    const world = await createWorld();
    const run = await operation(world);
    const failure = new Error('The database is down');
    breakStore(world, () => {
      throw failure;
    });

    await expect(run()).rejects.toBe(failure);
  },
);

test.each(storeCalls)(
  'a rejection from %s during %s is passed on unchanged',
  async (_method, _name, operation, breakStore) => {
    const world = await createWorld();
    const run = await operation(world);
    const failure = new Error('The database is down');
    breakStore(world, () => Promise.reject(failure));

    await expect(run()).rejects.toBe(failure);
  },
);

test.each<[string, Partial<RelyingPartyConfig>]>([
  ['an rpId with a scheme', { rpId: 'https://example.com' }],
  ['an expected origin without a scheme', { expectedOrigin: 'example.com' }],
])('creating ceremonies with %s throws TypeError', (_description, mistake) => {
  expect(() =>
    createPasskeyCeremonies({
      ...config,
      ...mistake,
      store: createMemoryPasskeyStore(),
      challenges: createMemoryChallengeStore(),
    }),
  ).toThrow(TypeError);
});
