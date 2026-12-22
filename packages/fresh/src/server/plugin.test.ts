import { HttpError } from 'fresh';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { PasskeyAlreadyRegistered } from '@ionaru/fresh-passkeys/server';
import type { PasskeyConfig } from '@ionaru/fresh-passkeys/server';

import {
  addPasskeyPath,
  authenticatePath,
  createPasskeyApp,
  getRequest,
  postRequest,
  registerPath,
} from '../test-support/passkey-app.ts';
import type { AppState, FaultPoint, PasskeyApp } from '../test-support/passkey-app.ts';

type Config = PasskeyConfig<AppState>;

beforeEach(() => {
  // Fresh logs 404, 405, server faults and plain errors.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const readReply = async (response: Response): Promise<{ status: number; body: string }> => ({
  status: response.status,
  body: await response.text(),
});

const readJsonReply = async (response: Response): Promise<{ status: number; body: unknown }> => ({
  status: response.status,
  body: await response.json(),
});

/** Puts a passkey in the store without a ceremony, so that a sign-in can begin. */
const storePasskey = (host: PasskeyApp, userId: string): void => {
  host.memory.usernames.set(userId, 'ada');
  host.memory.createPasskey({
    userId,
    credentialId: 'AAAA',
    publicKey: 'AAAA',
    counter: 0,
    transports: [],
    userHandle: 'AAAA',
    backedUp: false,
    userVerified: true,
  });
};

test('passkeyAuth returns the app it got', () => {
  const host = createPasskeyApp();

  expect(host.returned).toBe(host.app);
});

const defaultPaths = [registerPath, addPasskeyPath, authenticatePath] as const;

const endpointSettings: {
  name: string;
  settings: Partial<Config>;
  paths: readonly [register: string, addPasskey: string, authenticate: string];
  gone: readonly string[];
}[] = [
  { name: 'the default paths', settings: {}, paths: defaultPaths, gone: [] },
  {
    name: 'another basePath',
    settings: { basePath: '/auth' },
    paths: ['/auth/register', '/auth/add-passkey', '/auth/authenticate'],
    gone: defaultPaths,
  },
  {
    name: 'other paths',
    settings: {
      paths: { register: '/sign-up', addPasskey: '/new-passkey', authenticate: '/sign-in' },
    },
    paths: ['/api/auth/sign-up', '/api/auth/new-passkey', '/api/auth/sign-in'],
    gone: defaultPaths,
  },
];

test.each(endpointSettings)(
  'GET and POST exist on the three endpoints, and only there, with $name',
  async ({ settings, paths, gone }) => {
    const host = createPasskeyApp(settings);
    storePasskey(host, 'user-1');
    const [register, addPasskey, authenticate] = paths;

    const statuses = async (requests: Request[]): Promise<number[]> => {
      const responses = await Promise.all(requests.map((request) => host.send(request)));
      return responses.map((response) => response.status);
    };

    expect(
      await statuses([
        getRequest(`${register}?username=grace`),
        getRequest(addPasskey, 'user-1'),
        getRequest(authenticate),
      ]),
    ).toEqual([200, 200, 200]);
    // An empty body is refused by the endpoint itself, which shows that it is there.
    expect(
      await statuses([
        postRequest(register, {}),
        postRequest(addPasskey, {}, 'user-1'),
        postRequest(authenticate, {}),
      ]),
    ).toEqual([400, 400, 400]);
    expect(
      await statuses(
        gone.flatMap((path) => [getRequest(path, 'user-1'), postRequest(path, {}, 'user-1')]),
      ),
    ).toEqual(gone.flatMap(() => [404, 404]));
  },
);

test('the routes that the app added before and after passkeyAuth keep working', async () => {
  const host = createPasskeyApp(
    {},
    {
      before: (app) => {
        app.get('/before', () => new Response('added before'));
      },
      after: (app) => {
        app.get('/after', () => new Response('added after'));
      },
    },
  );

  expect(await readReply(await host.send(getRequest('/before')))).toEqual({
    status: 200,
    body: 'added before',
  });
  expect(await readReply(await host.send(getRequest('/after')))).toEqual({
    status: 200,
    body: 'added after',
  });
});

test.each(defaultPaths)(
  'PUT on %s gets what Fresh answers for a route of the app',
  async (path) => {
    const host = createPasskeyApp(
      {},
      {
        after: (app) => {
          app.get('/plain', () => new Response('got'));
          app.post('/plain', () => new Response('posted'));
        },
      },
    );
    const put = (target: string): Request =>
      new Request(new URL(target, 'https://example.com'), { method: 'PUT' });

    const expected = await readReply(await host.send(put('/plain')));
    const reply = await readReply(await host.send(put(path)));

    expect(reply).toEqual(expected);
  },
);

test('a visitor registers, signs in, adds a passkey and signs in with it, through the hooks', async () => {
  const onRegistered = vi.fn<Config['onRegistered']>((verified) => {
    const { pendingUserId, username, ...credential } = verified;
    host.memory.createPasskey({ ...credential, userId: pendingUserId });
    host.memory.usernames.set(pendingUserId, username);
    return Response.json({ userId: pendingUserId }, { status: 201 });
  });
  const onAuthenticated = vi.fn<Config['onAuthenticated']>(() => new Response('signed in'));
  const host: PasskeyApp = createPasskeyApp({ onRegistered, onAuthenticated });

  const registration = await host.prepareRegistration('ada');
  const registered = await host.send(registration.request);

  expect(registered).toBe(onRegistered.mock.results[0]?.value);
  expect(onRegistered).toHaveBeenCalledTimes(1);
  expect(onRegistered.mock.calls[0]?.[0]).toMatchObject({
    username: 'ada',
    credentialId: registration.credential.id,
  });
  expect(onRegistered.mock.calls[0]?.[1]).toBe(host.states.at(-1));
  const userId = onRegistered.mock.calls[0]?.[0].pendingUserId ?? 'onRegistered was not called';

  const signIn = await host.prepareAuthentication(registration.credential);
  const signedIn = await host.send(signIn.request);

  expect(signedIn).toBe(onAuthenticated.mock.results[0]?.value);
  expect(onAuthenticated.mock.calls[0]?.[0]).toBe(userId);
  expect(onAuthenticated.mock.calls[0]?.[1]).toBe(host.states.at(-1));
  expect(onAuthenticated.mock.calls[0]?.[2]).toMatchObject({
    passkey: { userId, credentialId: registration.credential.id },
  });

  const addition = await host.prepareAddPasskey(userId);
  const added = await readJsonReply(await host.send(addition.request));

  expect(added).toEqual({ status: 201, body: { ok: true, credentialId: addition.credential.id } });

  const secondSignIn = await host.prepareAuthentication(addition.credential);
  const signedInAgain = await host.send(secondSignIn.request);

  expect(signedInAgain).toBe(onAuthenticated.mock.results[1]?.value);
  expect(onAuthenticated.mock.calls[1]?.[0]).toBe(userId);
  expect(onAuthenticated.mock.calls[1]?.[2]).toMatchObject({
    passkey: { userId, credentialId: addition.credential.id },
  });
});

test('getSessionUserId gets the state that the middleware filled', async () => {
  const getSessionUserId = vi.fn<Config['getSessionUserId']>((state) => state.sessionUserId);
  const host = createPasskeyApp({ getSessionUserId });
  host.memory.usernames.set('user-1', 'ada');

  const response = await host.send(getRequest(addPasskeyPath, 'user-1'));

  expect(response.status).toBe(200);
  expect(getSessionUserId.mock.calls[0]?.[0]).toBe(host.states.at(-1));
});

const anonymousRequests = [
  { method: 'GET', request: () => getRequest(addPasskeyPath) },
  {
    method: 'POST',
    request: () => postRequest(addPasskeyPath, { challengeId: 'any', credential: {} }),
  },
];

test.each(anonymousRequests)(
  '$method add-passkey without a session user is unauthorized',
  async ({ request }) => {
    const host = createPasskeyApp();

    const reply = await readJsonReply(await host.send(request()));

    expect(reply).toEqual({ status: 401, body: { error: 'Unauthorized' } });
  },
);

/** For every place where the host's code runs: a request that gets there. */
const requestsReaching: Record<FaultPoint, (host: PasskeyApp) => Promise<Request>> = {
  getSessionUserId: async () => getRequest(addPasskeyPath, 'user-1'),
  validateUsername: async () => getRequest(`${registerPath}?username=ada`),
  saveChallenge: async () => getRequest(`${registerPath}?username=ada`),
  hasAnyPasskeys: async () => getRequest(authenticatePath),
  onRegistered: async (host) => (await host.prepareRegistration()).request,
  onAuthenticated: async (host) =>
    (await host.prepareAuthentication(await host.register())).request,
  findPasskey: async (host) => (await host.prepareAuthentication(await host.register())).request,
};

const faultPoints = Object.keys(requestsReaching) as FaultPoint[];

const httpErrors = [
  { kind: 'a 403 with a message', create: () => new HttpError(403, 'Members only') },
  { kind: 'a 503 without a message', create: () => new HttpError(503) },
];

test.each(faultPoints.flatMap((point) => httpErrors.map((httpError) => ({ point, ...httpError }))))(
  'Fresh answers $kind thrown by $point as it does for a plain handler',
  async ({ point, create }) => {
    const error = create();
    const host = createPasskeyApp(
      {},
      {
        after: (app) => {
          app.get('/plain', () => {
            throw error;
          });
        },
      },
    );
    const request = await requestsReaching[point](host);
    const expected = await readReply(await host.send(getRequest('/plain')));
    host.faults.set(point, error);

    const reply = await readReply(await host.send(request));

    expect(reply).toEqual(expected);
    expect(host.reports).toEqual([]);
  },
);

test.each(faultPoints)(
  'another error thrown by %s is answered with 500 and reported to onError',
  async (point) => {
    const host = createPasskeyApp();
    const request = await requestsReaching[point](host);
    const error = new Error('database at 10.0.0.1 is down');
    host.faults.set(point, error);

    const reply = await readJsonReply(await host.send(request));

    expect(reply).toEqual({ status: 500, body: { error: 'Internal server error' } });
    expect(host.reports).toHaveLength(1);
    expect(host.reports[0]?.error).toBe(error);
    expect(host.reports[0]?.request).toBe(request);
  },
);

test('PasskeyAlreadyRegistered thrown by onRegistered is answered with 409', async () => {
  const host = createPasskeyApp({
    onRegistered: () => {
      throw new PasskeyAlreadyRegistered();
    },
  });
  const { request } = await host.prepareRegistration();

  const reply = await readJsonReply(await host.send(request));

  expect(reply).toEqual({
    status: 409,
    body: { _tag: 'PasskeyAlreadyRegistered', error: 'Credential already registered' },
  });
});

const badConfigurations: { name: string; settings: Partial<Config> }[] = [
  { name: 'an rpId that is a URL', settings: { rpId: 'https://example.com' } },
  {
    name: 'no expectedOrigin',
    // A JavaScript caller can leave it out.
    settings: { expectedOrigin: undefined as unknown as string },
  },
  { name: 'a basePath without a slash', settings: { basePath: 'auth' } },
];

test.each(badConfigurations)('passkeyAuth with $name throws a TypeError', ({ settings }) => {
  expect(() => createPasskeyApp(settings)).toThrow(TypeError);
});

test('a passkey that version 1.1.0 stored signs in and is excluded when adding another', async () => {
  const host = createPasskeyApp();
  const credential = await host.register();
  const stored = host.memory.passkeys.get(credential.id);
  if (stored === undefined) {
    throw new Error('The registration stored no passkey.');
  }
  const { userHandle: _userHandle, ...row } = stored;
  // A JavaScript store hands back the JSON text of its column.
  host.memory.passkeys.set(credential.id, {
    ...row,
    transports: '["internal"]',
  } as unknown as typeof stored);

  const signIn = await host.prepareAuthentication(credential);
  const signedIn = await host.send(signIn.request);
  const adding = await host.send(getRequest(addPasskeyPath, stored.userId));

  expect(signedIn.status).toBe(200);
  expect(adding.status).toBe(200);
  const { options } = (await adding.json()) as {
    options: { excludeCredentials: { id: string }[] };
  };
  expect(options.excludeCredentials.map((excluded) => excluded.id)).toContain(credential.id);
});
