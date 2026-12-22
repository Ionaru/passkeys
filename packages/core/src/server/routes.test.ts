import { expect, test, vi } from 'vitest';

import { PasskeyAlreadyRegistered } from '@ionaru/passkeys/server';
import type { PasskeyRoutesOptions } from '@ionaru/passkeys/server';

import {
  addPasskeyPath,
  authenticatePath,
  createRouteClient,
  getRequest,
  libraryReply,
  origin,
  postRequest,
  readReply,
  registerPath,
  sessionUser,
} from './test-support/route-client.ts';
import type {
  FinishEndpoint,
  HostContext,
  RouteClientSettings,
} from './test-support/route-client.ts';

type Options = PasskeyRoutesOptions<HostContext>;

const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

const registerRequest = (username: string): Request =>
  getRequest(`${registerPath}?${new URLSearchParams({ username }).toString()}`);

const describeRoutes = (settings?: RouteClientSettings): string[] =>
  createRouteClient(settings)
    .routes.map((route) => `${route.method} ${route.path}`)
    .toSorted();

const sixRoutes = (register: string, addPasskey: string, authenticate: string): string[] =>
  [register, addPasskey, authenticate]
    .flatMap((path) => [`GET ${path}`, `POST ${path}`])
    .toSorted();

const pathSettings: { name: string; settings: RouteClientSettings; expected: string[] }[] = [
  {
    name: 'the defaults',
    settings: {},
    expected: sixRoutes(registerPath, addPasskeyPath, authenticatePath),
  },
  {
    name: 'another basePath',
    settings: { basePath: '/auth' },
    expected: sixRoutes('/auth/register', '/auth/add-passkey', '/auth/authenticate'),
  },
  {
    name: 'an empty basePath',
    settings: { basePath: '' },
    expected: sixRoutes('/register', '/add-passkey', '/authenticate'),
  },
  {
    name: 'a basePath and one other path',
    settings: { basePath: '/auth', paths: { register: '/sign-up' } },
    expected: sixRoutes('/auth/sign-up', '/auth/add-passkey', '/auth/authenticate'),
  },
];

test.each(pathSettings)('the six routes have the paths for $name', ({ settings, expected }) => {
  expect(describeRoutes(settings)).toEqual(expected);
});

const badConfigurations: { name: string; settings: RouteClientSettings }[] = [
  { name: 'an rpId that is a URL', settings: { rpId: 'https://example.com' } },
  { name: 'an expectedOrigin without a scheme', settings: { expectedOrigin: 'example.com' } },
  {
    name: 'an expectedOrigin list with one bad entry',
    settings: { expectedOrigin: [origin, 'https://example.com/'] },
  },
  { name: 'an empty expectedOrigin list', settings: { expectedOrigin: [] } },
];

test.each(badConfigurations)(
  'creating the routes with $name throws a TypeError',
  ({ settings }) => {
    expect(() => createRouteClient(settings)).toThrow(TypeError);
  },
);

test('the successful responses that the library makes itself are not cached', async () => {
  const client = createRouteClient();

  const beginRegister = await client.send(registerRequest('ada'));
  const addPasskey = await client.prepareAddPasskey();
  const beginAdd = await client.send(getRequest(addPasskeyPath), sessionUser);
  const finishAdd = await client.finish(addPasskey);
  const beginAuthenticate = await client.send(getRequest(authenticatePath));

  expect(
    [beginRegister, beginAdd, finishAdd, beginAuthenticate].map((response) => ({
      status: response.status,
      cacheControl: response.headers.get('cache-control'),
    })),
  ).toEqual([
    { status: 200, cacheControl: 'no-store' },
    { status: 200, cacheControl: 'no-store' },
    { status: 201, cacheControl: 'no-store' },
    { status: 200, cacheControl: 'no-store' },
  ]);
});

test('the response of onRegistered is returned as the same untouched object', async () => {
  const hookResponse = new Response('welcome', { status: 202, headers: { 'x-host': 'yes' } });
  const client = createRouteClient({ onRegistered: () => hookResponse });

  const response = await client.finish(await client.prepareRegistration());

  expect(response).toBe(hookResponse);
  expect(response.headers.get('cache-control')).toBeNull();
});

test('the response of onAuthenticated is returned as the same untouched object', async () => {
  const hookResponse = new Response('welcome back', { status: 202 });
  const client = createRouteClient({ onAuthenticated: async () => hookResponse });

  const response = await client.finish(await client.prepareAuthentication());

  expect(response).toBe(hookResponse);
  expect(response.headers.get('cache-control')).toBeNull();
});

test('beginning a registration answers options for the trimmed username and a new user ID', async () => {
  const client = createRouteClient();

  const reply = await readReply(await client.send(registerRequest('  ada  ')));

  expect(reply).toEqual(
    libraryReply(200, {
      challengeId: client.savedChallenges[0]?.challengeId,
      options: expect.objectContaining({
        challenge: client.savedChallenges[0]?.entry.challenge,
        user: expect.objectContaining({ name: 'ada' }),
      }),
    }),
  );
  expect(client.savedChallenges).toHaveLength(1);
  expect(client.savedChallenges[0]?.entry).toMatchObject({
    purpose: 'register',
    userId: expect.stringMatching(uuidPattern),
  });
});

const refusedUsernames = [
  { name: 'no username', query: '', error: 'Username is required' },
  { name: 'an empty username', query: '?username=', error: 'Username is required' },
  { name: 'a blank username', query: '?username=%20%20%20', error: 'Username is required' },
  {
    name: 'a username of 257 characters',
    query: `?username=${'a'.repeat(257)}`,
    error: 'Username is too long',
  },
];

test.each(refusedUsernames)(
  'beginning a registration with $name is refused without asking validateUsername',
  async ({ query, error }) => {
    const validateUsername = vi.fn<(username: string) => null>(() => null);
    const client = createRouteClient({ validateUsername });

    const reply = await readReply(await client.send(getRequest(`${registerPath}${query}`)));

    expect(reply).toEqual(libraryReply(400, { error }));
    expect(validateUsername).not.toHaveBeenCalled();
    expect(client.savedChallenges).toEqual([]);
    expect(client.reports).toEqual([]);
  },
);

test('a username of 256 characters is accepted', async () => {
  const client = createRouteClient();

  const response = await client.send(registerRequest('a'.repeat(256)));

  expect(response.status).toBe(200);
});

const validators: { kind: string; answer: (text: string | null) => Options['validateUsername'] }[] =
  [
    { kind: 'a plain value', answer: (text) => () => text },
    { kind: 'a promise', answer: (text) => async () => text },
  ];

test.each(validators)(
  'a username that validateUsername refuses with $kind gets its text and no challenge',
  async ({ answer }) => {
    const client = createRouteClient({ validateUsername: answer('That name is taken') });

    const reply = await readReply(await client.send(registerRequest('ada')));

    expect(reply).toEqual(libraryReply(400, { error: 'That name is taken' }));
    expect(client.savedChallenges).toEqual([]);
  },
);

test.each(validators)(
  'a username that validateUsername accepts with $kind begins the registration',
  async ({ answer }) => {
    const client = createRouteClient({ validateUsername: answer(null) });

    const response = await client.send(registerRequest('ada'));

    expect(response.status).toBe(200);
  },
);

test.each([' admin', 'admin ', '\u00A0admin\t'])(
  'Security: validateUsername judges %j as the name that would be registered',
  async (username) => {
    const validateUsername = vi.fn<(name: string) => string | null>((name) =>
      name === 'admin' ? 'That name is taken' : null,
    );
    const client = createRouteClient({ validateUsername });

    const reply = await readReply(
      await client.send(getRequest(`${registerPath}?username=${encodeURIComponent(username)}`)),
    );

    expect(reply).toEqual(libraryReply(400, { error: 'That name is taken' }));
    expect(validateUsername).toHaveBeenCalledExactlyOnceWith('admin', { sessionUserId: null });
    expect(client.savedChallenges).toEqual([]);
  },
);

test('validateUsername can refuse a sign-up by someone who is signed in, before the prompt', async () => {
  const client = createRouteClient({
    validateUsername: (_username, context) =>
      context.sessionUserId === null ? null : 'You are already signed in',
  });

  const refused = await readReply(await client.send(registerRequest('ada'), sessionUser));

  expect(refused).toEqual(libraryReply(400, { error: 'You are already signed in' }));
  expect(client.savedChallenges).toEqual([]);
  expect((await client.send(registerRequest('ada'))).status).toBe(200);
});

test('spaces around a username do not count towards its length', async () => {
  const client = createRouteClient();

  const response = await client.send(registerRequest(`  ${'a'.repeat(256)}  `));

  expect(response.status).toBe(200);
});

test('validateUsername can use the other settings through this', async () => {
  const settings = {
    refused: 'root',
    validateUsername(this: { refused: string }, name: string): string | null {
      return name === this.refused ? 'Refused' : null;
    },
  };
  const client = createRouteClient(settings as unknown as Options);

  const reply = await readReply(await client.send(registerRequest('root')));

  expect(reply).toEqual(libraryReply(400, { error: 'Refused' }));
});

test('expectedOrigin, onError and rethrow can use the other settings through this', async () => {
  const reported = new Error('for onError');
  const passedOn = new Error('for the framework');
  const settings = {
    allowed: 'https://example.com',
    seen: [] as unknown[],
    passedOn,
    expectedOrigin(this: { allowed: string }): string {
      return this.allowed;
    },
    onError(this: { seen: unknown[] }, error: unknown): void {
      this.seen.push(error);
    },
    rethrow(this: { passedOn: Error }, error: unknown): boolean {
      return error === this.passedOn;
    },
  };
  const client = createRouteClient(settings as unknown as Options);

  expect((await client.finish(await client.prepareRegistration())).status).toBe(201);

  client.faults.set('hasAnyPasskeys', reported);
  expect((await client.send(getRequest(authenticatePath))).status).toBe(500);
  expect(settings.seen).toEqual([reported]);

  client.faults.set('hasAnyPasskeys', passedOn);
  await expect(client.send(getRequest(authenticatePath))).rejects.toBe(passedOn);
});

test('a finished registration calls onRegistered once with the verified passkey and the context', async () => {
  const hookResponse = new Response('created', { status: 201 });
  const onRegistered = vi.fn<Options['onRegistered']>(() => hookResponse);
  const client = createRouteClient({ onRegistered });
  const prepared = await client.prepareRegistration();

  const response = await client.finish(prepared);

  const saved = client.savedChallenges[0]?.entry;
  expect(response).toBe(hookResponse);
  expect(onRegistered).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      pendingUserId: saved?.purpose === 'register' ? saved.userId : 'no saved user ID',
      username: 'ada',
      credentialId: prepared.credential.id,
      userHandle: prepared.credential.userHandle,
      counter: 0,
      userVerified: true,
      backedUp: false,
    }),
    { sessionUserId: null },
  );
});

const spacedUsernames = [
  { name: 'at the beginning', began: '  ada  ', finished: 'ada' },
  { name: 'at the end', began: 'ada', finished: '  ada  ' },
];

test.each(spacedUsernames)(
  'surrounding spaces in the username $name do not make it differ',
  async ({ began, finished }) => {
    const client = createRouteClient();
    const prepared = await client.prepareRegistration(began);

    const response = await client.finish({
      ...prepared,
      body: { ...prepared.body, username: finished },
    });

    expect(response.status).toBe(201);
  },
);

test('finishing a registration under another username is refused and registers nothing', async () => {
  const onRegistered = vi.fn<Options['onRegistered']>(() => new Response(null, { status: 201 }));
  const client = createRouteClient({ onRegistered });
  const prepared = await client.prepareRegistration('ada');

  const reply = await readReply(
    await client.finish({ ...prepared, body: { ...prepared.body, username: 'grace' } }),
  );

  expect(reply).toEqual(libraryReply(400, { error: 'Username does not match registration' }));
  expect(onRegistered).not.toHaveBeenCalled();
  expect(client.reports).toEqual([]);
});

test('PasskeyAlreadyRegistered thrown by onRegistered is answered with 409', async () => {
  const client = createRouteClient({
    onRegistered: async () => {
      throw new PasskeyAlreadyRegistered();
    },
  });

  const reply = await readReply(await client.finish(await client.prepareRegistration()));

  expect(reply).toEqual(
    libraryReply(409, {
      _tag: 'PasskeyAlreadyRegistered',
      error: 'Credential already registered',
    }),
  );
});

const sessionAnswers: { name: string; getSessionUserId: Options['getSessionUserId'] }[] = [
  { name: 'null', getSessionUserId: () => null },
  { name: 'an empty string', getSessionUserId: () => '' },
  { name: 'a promise for null', getSessionUserId: async () => null },
];

test.each(sessionAnswers)(
  'adding a passkey is unauthorized when the session user is $name',
  async ({ getSessionUserId }) => {
    const client = createRouteClient({ getSessionUserId });

    const began = await readReply(await client.send(getRequest(addPasskeyPath)));
    const finished = await readReply(
      await client.send(postRequest(addPasskeyPath, { challengeId: 'any', credential: {} })),
    );

    expect(began).toEqual(libraryReply(401, { error: 'Unauthorized' }));
    expect(finished).toEqual(libraryReply(401, { error: 'Unauthorized' }));
    expect(client.savedChallenges).toEqual([]);
    expect(client.reports).toEqual([]);
  },
);

test('beginning to add a passkey awaits the session user and answers options', async () => {
  const client = createRouteClient({ getSessionUserId: async () => sessionUser });
  client.memory.usernames.set(sessionUser, 'ada');

  const reply = await readReply(await client.send(getRequest(addPasskeyPath)));

  expect(reply).toEqual(
    libraryReply(200, {
      challengeId: client.savedChallenges[0]?.challengeId,
      options: expect.objectContaining({ challenge: client.savedChallenges[0]?.entry.challenge }),
    }),
  );
});

const unreadableRequests = [
  {
    name: 'a wrong media type',
    request: () => postRequest(addPasskeyPath, '{}', { 'content-type': 'text/plain' }),
  },
  { name: 'a body that is not JSON', request: () => postRequest(addPasskeyPath, 'not JSON') },
  { name: 'a body over the limit', request: () => postRequest(addPasskeyPath, ' '.repeat(65_537)) },
];

test.each(unreadableRequests)(
  'the session is checked before $name is looked at',
  async ({ request }) => {
    const client = createRouteClient();

    const reply = await readReply(await client.send(request()));

    expect(reply).toEqual(libraryReply(401, { error: 'Unauthorized' }));
  },
);

test('a finished add-passkey answers the credential ID and stores it for the session user', async () => {
  const client = createRouteClient();
  const prepared = await client.prepareAddPasskey();

  const reply = await readReply(await client.finish(prepared));

  expect(reply).toEqual(libraryReply(201, { ok: true, credentialId: prepared.credential.id }));
  expect(client.memory.passkeys.get(prepared.credential.id)).toMatchObject({
    userId: sessionUser,
    credentialId: prepared.credential.id,
  });
});

test('finishing to add a passkey with the challenge of another user is unauthorized', async () => {
  const client = createRouteClient();
  const prepared = await client.prepareAddPasskey();

  const reply = await readReply(await client.finish({ ...prepared, sessionUserId: 'user-2' }));

  expect(reply).toEqual(
    libraryReply(401, {
      _tag: 'PasskeyChallengeNotOwned',
      error: 'Challenge does not belong to the signed-in user',
    }),
  );
  expect(client.memory.passkeys.size).toBe(0);
});

test('beginning a sign-in answers a challenge ID and options', async () => {
  const client = createRouteClient();
  await client.register();

  const reply = await readReply(await client.send(getRequest(authenticatePath)));

  const saved = client.savedChallenges.at(-1);
  expect(reply).toEqual(
    libraryReply(200, {
      challengeId: saved?.challengeId,
      options: expect.objectContaining({ challenge: saved?.entry.challenge }),
    }),
  );
});

test('beginning a sign-in without any passkey answers 404', async () => {
  const client = createRouteClient();

  const reply = await readReply(await client.send(getRequest(authenticatePath)));

  expect(reply).toEqual(
    libraryReply(404, { _tag: 'PasskeyNoneRegistered', error: 'No passkeys registered' }),
  );
});

test('a finished sign-in calls onAuthenticated once with the user, the context and the result', async () => {
  const hookResponse = new Response('signed in');
  const onAuthenticated = vi.fn<Options['onAuthenticated']>(() => hookResponse);
  const client = createRouteClient({ onAuthenticated });
  const prepared = await client.prepareAuthentication();
  const userId = client.memory.passkeys.get(prepared.credential.id)?.userId;

  const response = await client.finish(prepared);

  expect(response).toBe(hookResponse);
  expect(onAuthenticated).toHaveBeenCalledExactlyOnceWith(
    userId,
    { sessionUserId: null },
    expect.objectContaining({
      passkey: expect.objectContaining({ userId, credentialId: prepared.credential.id }),
      userVerified: true,
      backedUp: false,
    }),
  );
});

const finishEndpoints: { endpoint: FinishEndpoint; verificationText: string }[] = [
  { endpoint: 'register', verificationText: 'Registration verification failed' },
  { endpoint: 'add-passkey', verificationText: 'Registration verification failed' },
  { endpoint: 'authenticate', verificationText: 'Auth verification failed' },
];

test.each(finishEndpoints)(
  'finishing $endpoint with an unknown challenge answers Invalid challenge',
  async ({ endpoint }) => {
    const client = createRouteClient();
    const prepared = await client.prepare(endpoint);

    const reply = await readReply(
      await client.finish({
        ...prepared,
        body: { ...prepared.body, challengeId: crypto.randomUUID() },
      }),
    );

    expect(reply).toEqual(
      libraryReply(400, { _tag: 'PasskeyChallengeInvalid', error: 'Invalid challenge' }),
    );
  },
);

test.each(finishEndpoints)(
  'a response from another origin on $endpoint answers its verification text',
  async ({ endpoint, verificationText }) => {
    let expectedOrigin = origin;
    const client = createRouteClient({ expectedOrigin: () => expectedOrigin });
    const prepared = await client.prepare(endpoint);
    expectedOrigin = 'https://other.example';

    const reply = await readReply(await client.finish(prepared));

    expect(reply).toEqual(
      libraryReply(401, { _tag: 'PasskeyVerificationFailed', error: verificationText }),
    );
  },
);

test('a sign-in response without a credential ID answers Missing credential id', async () => {
  const client = createRouteClient();
  const prepared = await client.prepareAuthentication();
  const credential = Object.fromEntries(
    Object.entries(prepared.body.credential as unknown as Record<string, unknown>).filter(
      ([name]) => name !== 'id',
    ),
  );

  const reply = await readReply(
    await client.finish({ ...prepared, body: { ...prepared.body, credential } }),
  );

  expect(reply).toEqual(
    libraryReply(401, { _tag: 'PasskeyMissingCredentialId', error: 'Missing credential id' }),
  );
});

test('a sign-in with a passkey that is not stored answers Unknown credential', async () => {
  const client = createRouteClient();
  const prepared = await client.prepareAuthentication();
  client.memory.passkeys.clear();

  const reply = await readReply(await client.finish(prepared));

  expect(reply).toEqual(
    libraryReply(404, { _tag: 'PasskeyUnknownCredential', error: 'Unknown credential' }),
  );
});

test('registering a credential ID of 1024 bytes answers Credential ID too long', async () => {
  const client = createRouteClient();
  const prepared = await client.prepareRegistration('ada', { credentialIdLength: 1024 });

  const reply = await readReply(await client.finish(prepared));

  expect(reply).toEqual(
    libraryReply(401, { _tag: 'PasskeyCredentialIdTooLong', error: 'Credential ID too long' }),
  );
});

const alreadyRegistered = libraryReply(409, {
  _tag: 'PasskeyAlreadyRegistered',
  error: 'Credential already registered',
});

test('registering a credential ID that is stored already answers 409', async () => {
  const client = createRouteClient();
  const credential = await client.register('ada');
  const prepared = await client.prepareRegistration('grace', { credentialId: credential.id });

  const reply = await readReply(await client.finish(prepared));

  expect(reply).toEqual(alreadyRegistered);
});

test('adding a credential ID that is stored already answers 409', async () => {
  const client = createRouteClient();
  const credential = await client.register('grace');
  const prepared = await client.prepareAddPasskey({ credentialId: credential.id });

  const reply = await readReply(await client.finish(prepared));

  expect(reply).toEqual(alreadyRegistered);
});
