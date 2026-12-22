import { afterEach, describe, expect, test, vi } from 'vitest';

import { PasskeyAlreadyRegistered } from '@ionaru/qwik-passkeys/server';
import type { PasskeyConfig } from '@ionaru/qwik-passkeys/server';

import {
  addPasskeyPath,
  authenticatePath,
  createPasskeyHost,
  getRequest,
  origin,
  postHeaders,
  postRequest,
  registerPath,
  sessionKey,
} from '../test-support/passkey-host.ts';
import type { Fault, FaultPoint, PasskeyHost } from '../test-support/passkey-host.ts';
import { setBasePathname } from '../test-support/router-config.ts';
import { unansweredStatus } from '../test-support/send.ts';

type Config = PasskeyConfig;
type Event = Parameters<Config['getSessionUserId']>[0];

const readJsonReply = async (response: Response): Promise<{ status: number; body: unknown }> => ({
  status: response.status,
  body: await response.json(),
});

/** The cookies the client gets, without their attributes. */
const cookiePairs = (response: Response): string[] =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0] ?? '')
    .toSorted();

const endpointRequests = [
  {
    name: 'GET register',
    request: () => getRequest(`${registerPath}?username=grace`),
    status: 200,
  },
  { name: 'GET add-passkey', request: () => getRequest(addPasskeyPath, 'user-1'), status: 200 },
  { name: 'GET authenticate', request: () => getRequest(authenticatePath), status: 200 },
  // An empty body is refused by the endpoint itself, which shows that it is there.
  { name: 'POST register', request: () => postRequest(registerPath, {}), status: 400 },
  {
    name: 'POST add-passkey',
    request: () => postRequest(addPasskeyPath, {}, 'user-1'),
    status: 400,
  },
  { name: 'POST authenticate', request: () => postRequest(authenticatePath, {}), status: 400 },
];

test.each(endpointRequests)(
  '$name answers without a route file and runs no later plugin',
  async ({ request, status }) => {
    const host = createPasskeyHost();
    host.storePasskey('user-1');

    const response = await host.send(request());

    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(host.passedOn).toEqual([]);
  },
);

test('a visitor registers, signs in, adds a passkey and signs in with it, through the hooks', async () => {
  const onRegistered = vi.fn<Config['onRegistered']>((verified) => {
    const { pendingUserId, username, ...credential } = verified;
    host.memory.createPasskey({ ...credential, userId: pendingUserId });
    host.memory.usernames.set(pendingUserId, username);
    return Response.json({ userId: pendingUserId }, { status: 201 });
  });
  const onAuthenticated = vi.fn<Config['onAuthenticated']>((userId) =>
    Response.json({ user: { userId } }),
  );
  const host: PasskeyHost = createPasskeyHost({ onRegistered, onAuthenticated });

  const registration = await host.prepareRegistration('ada');
  const registered = await readJsonReply(await host.send(registration.request));

  const userId = onRegistered.mock.calls[0]?.[0].pendingUserId ?? 'onRegistered was not called';
  expect(registered).toEqual({ status: 201, body: { userId } });
  expect(onRegistered).toHaveBeenCalledTimes(1);
  expect(onRegistered.mock.calls[0]?.[0]).toMatchObject({
    username: 'ada',
    credentialId: registration.credential.id,
  });
  expect(onRegistered.mock.calls[0]?.[1].request).toBe(registration.request);
  expect(onRegistered.mock.calls[0]?.[1]).toBe(host.currentEvent());
  expect(onRegistered.mock.calls[0]?.[1].sharedMap.has(sessionKey)).toBe(true);

  const signIn = await host.prepareAuthentication(registration.credential);
  const signedIn = await readJsonReply(await host.send(signIn.request));

  expect(signedIn).toEqual({ status: 200, body: { user: { userId } } });
  expect(onAuthenticated.mock.calls[0]?.[0]).toBe(userId);
  expect(onAuthenticated.mock.calls[0]?.[1].request).toBe(signIn.request);
  expect(onAuthenticated.mock.calls[0]?.[1]).toBe(host.currentEvent());
  expect(onAuthenticated.mock.calls[0]?.[1].sharedMap.has(sessionKey)).toBe(true);
  expect(onAuthenticated.mock.calls[0]?.[2]).toMatchObject({
    passkey: { userId, credentialId: registration.credential.id },
  });

  // The signed-in user comes from what the earlier plugin put in `event.sharedMap`.
  const addition = await host.prepareAddPasskey(userId);
  const added = await readJsonReply(await host.send(addition.request));

  expect(added).toEqual({ status: 201, body: { ok: true, credentialId: addition.credential.id } });

  const secondSignIn = await host.prepareAuthentication(addition.credential);
  const signedInAgain = await readJsonReply(await host.send(secondSignIn.request));

  expect(signedInAgain).toEqual({ status: 200, body: { user: { userId } } });
  expect(onAuthenticated.mock.calls[1]?.[2]).toMatchObject({
    passkey: { userId, credentialId: addition.credential.id },
  });
  expect(host.passedOn).toEqual([]);
});

/** Both hooks that return the response, each with a request that reaches it. */
const answeringHooks: {
  hook: string;
  settings: (answer: (event: Event) => Response) => Partial<Config>;
  prepare: (host: PasskeyHost) => Promise<Request>;
}[] = [
  {
    hook: 'onRegistered',
    settings: (answer) => ({ onRegistered: (_verified, event) => answer(event) }),
    prepare: async (host) => (await host.prepareRegistration()).request,
  },
  {
    hook: 'onAuthenticated',
    settings: (answer) => ({ onAuthenticated: (_userId, event) => answer(event) }),
    prepare: async (host) => (await host.prepareAuthentication(await host.register())).request,
  },
];

test.each(answeringHooks)(
  'the client gets the cookies and headers of the event and of the response of $hook',
  async ({ settings, prepare }) => {
    const host = createPasskeyHost(
      settings((event) => {
        event.cookie.set('from-event', 'one', { path: '/' });
        event.cookie.set('shared', 'event', { path: '/' });
        event.headers.set('x-from-event', 'yes');
        const headers = new Headers({ 'x-from-response': 'yes' });
        headers.append('set-cookie', 'from-response=two; Path=/; HttpOnly');
        headers.append('set-cookie', 'shared=response; Path=/');
        return new Response('from the hook', { status: 202, headers });
      }),
    );

    const response = await host.send(await prepare(host));

    expect(response.status).toBe(202);
    expect(await response.text()).toBe('from the hook');
    expect(response.headers.get('x-from-event')).toBe('yes');
    expect(response.headers.get('x-from-response')).toBe('yes');
    expect(cookiePairs(response)).toEqual([
      'from-event=one',
      'from-response=two',
      'shared=response',
    ]);
    expect(response.headers.getSetCookie()).toContain('from-response=two; Path=/; HttpOnly');
    expect(response.headers.get('cache-control')).toBeNull();
  },
);

const coreAnswers = [
  { name: 'a 200', request: () => getRequest(`${registerPath}?username=ada`), status: 200 },
  { name: 'a 400', request: () => postRequest(registerPath, {}), status: 400 },
  { name: 'a 401', request: () => getRequest(addPasskeyPath), status: 401 },
];

const cacheSettings = [
  { after: 'no earlier header', earlier: {}, expected: 'no-store' },
  {
    after: 'an earlier public, max-age=60',
    earlier: { cacheControl: 'public, max-age=60' },
    expected: 'public, max-age=60, no-store',
  },
];

test.each(coreAnswers.flatMap((reply) => cacheSettings.map((cache) => ({ ...reply, ...cache }))))(
  "$name of core has the Cache-Control '$expected' with $after",
  async ({ request, status, earlier, expected }) => {
    const host = createPasskeyHost({}, earlier);

    const response = await host.send(request());

    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe(expected);
  },
);

const thrownAfterACookie: { kind: string; thrown: Fault; status: number }[] = [
  { kind: "core's 500", thrown: () => new Error('the database is down'), status: 500 },
  { kind: "core's 409", thrown: () => new PasskeyAlreadyRegistered(), status: 409 },
  { kind: "Qwik's 403", thrown: (event) => event.error(403, 'Members only'), status: 403 },
];

test.each(thrownAfterACookie)(
  'a cookie that a hook set before it threw is still sent with $kind',
  async ({ thrown, status }) => {
    const host = createPasskeyHost();
    const { request } = await host.prepareRegistration();
    host.faults.set('onRegistered', (event) => {
      event.cookie.set('session', 'planted', { path: '/' });
      return thrown(event);
    });

    const response = await host.send(request);

    expect(response.status).toBe(status);
    expect(cookiePairs(response)).toEqual(['session=planted']);
  },
);

/** For every place where the host's code runs: a request that gets there. */
const requestsReaching: Record<FaultPoint, (host: PasskeyHost) => Promise<Request>> = {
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

test.each(faultPoints)('a redirect thrown by %s reaches the client', async (point) => {
  const host = createPasskeyHost();
  const request = await requestsReaching[point](host);
  host.faults.set(point, (event) => event.redirect(302, '/x'));

  const response = await host.send(request);

  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/x');
  expect(host.reports).toEqual([]);
});

test.each(faultPoints)("event.error thrown by %s gets Qwik's own answer", async (point) => {
  const host = createPasskeyHost();
  const request = await requestsReaching[point](host);
  host.faults.set(point, (event) => event.error(403, 'Members only'));

  const response = await host.send(request);

  expect(response.status).toBe(403);
  expect(response.headers.get('content-type')).not.toContain('application/json');
  expect(await response.text()).toContain('Members only');
  expect(host.reports).toEqual([]);
});

const answeredByTheHook: { afterwards: string; fault: Fault }[] = [
  { afterwards: 'throws the result', fault: (event) => event.json(418, { teapot: true }) },
  {
    afterwards: 'throws another error',
    fault: (event) => {
      event.json(418, { teapot: true });
      return new Error('failed after the answer');
    },
  },
];

test.each(answeredByTheHook)(
  'a hook that answers with event.json and $afterwards gives the client that answer, once',
  async ({ fault }) => {
    const host = createPasskeyHost();
    const { request } = await host.prepareRegistration();
    host.faults.set('onRegistered', fault);

    // `send` rejects when a second response is attempted.
    const reply = await readJsonReply(await host.send(request));

    expect(reply).toEqual({ status: 418, body: { teapot: true } });
  },
);

const otherErrors = [
  { kind: 'an error', create: (): Error => new Error('database at 10.0.0.1 is down') },
  {
    kind: 'an error with status and data',
    create: (): Error =>
      Object.assign(new Error('database at 10.0.0.1 is down'), {
        status: 403,
        data: 'database at 10.0.0.1',
      }),
  },
];

test.each(faultPoints.flatMap((point) => otherErrors.map((other) => ({ point, ...other }))))(
  '$kind thrown by $point is answered with 500 and reported to onError',
  async ({ point, create }) => {
    const host = createPasskeyHost();
    const request = await requestsReaching[point](host);
    const error = create();
    host.faults.set(point, () => error);

    const reply = await readJsonReply(await host.send(request));

    expect(reply).toEqual({ status: 500, body: { error: 'Internal server error' } });
    expect(host.reports).toHaveLength(1);
    expect(host.reports[0]).toBe(error);
  },
);

test('PasskeyAlreadyRegistered thrown by onRegistered is answered with 409', async () => {
  const host = createPasskeyHost();
  const { request } = await host.prepareRegistration();
  host.faults.set('onRegistered', () => new PasskeyAlreadyRegistered());

  const reply = await readJsonReply(await host.send(request));

  expect(reply).toEqual({
    status: 409,
    body: { _tag: 'PasskeyAlreadyRegistered', error: 'Credential already registered' },
  });
});

const notMounted: {
  name: string;
  method: string;
  path: string;
  headers?: Record<string, string>;
}[] = [
  { name: 'the root', method: 'GET', path: '/' },
  { name: 'the base path', method: 'GET', path: '/api/auth' },
  { name: 'a longer path', method: 'GET', path: `${registerPath}s?username=ada` },
  ...['PUT', 'PATCH', 'DELETE', 'OPTIONS'].map((method) => ({
    name: `${method} on an endpoint`,
    method,
    path: registerPath,
  })),
  ...[`${registerPath}?username=ada`, addPasskeyPath, authenticatePath].map((path) => ({
    name: `HEAD ${path}`,
    method: 'HEAD',
    path,
  })),
  { name: 'a trailing slash', method: 'GET', path: `${registerPath}/?username=ada` },
  { name: 'a trailing slash', method: 'GET', path: `${authenticatePath}/` },
  { name: 'a trailing slash', method: 'POST', path: `${authenticatePath}/` },
  { name: 'a doubled slash', method: 'GET', path: '/api/auth//register?username=ada' },
  { name: 'upper case', method: 'GET', path: '/API/auth/register?username=ada' },
  { name: 'a percent-encoded letter', method: 'GET', path: '/api/auth/%72egister?username=ada' },
  {
    name: "Qwik's loader URL that names an endpoint",
    method: 'GET',
    path: '/q-loader-abc.def.json?username=ada',
    headers: { 'x-qwik-fullpath': registerPath },
  },
];

test.each(notMounted)(
  '$method $path ($name) goes on to the next plugin and stores no challenge',
  async ({ method, path, headers }) => {
    const host = createPasskeyHost();
    host.storePasskey('user-1');
    const request = new Request(`${origin}${path}`, {
      method,
      headers: { ...postHeaders('user-1'), ...headers },
    });

    const response = await host.send(request);

    expect(response.status).toBe(unansweredStatus);
    expect(host.passedOn).toHaveLength(1);
    expect(host.passedOn[0]).toBe(request);
    expect(host.savedChallenges).toEqual([]);
  },
);

describe('in an app without trailing slashes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Qwik's Vite plugin sets this global from the `trailingSlash` setting of the app.
  test("Qwik's route URL below an endpoint goes on to the next plugin and stores no challenge", async () => {
    vi.stubGlobal('__NO_TRAILING_SLASH__', true);
    const host = createPasskeyHost();
    const request = getRequest(`${registerPath}/q-route.json?username=ada`);

    const response = await host.send(request);

    expect(response.status).toBe(unansweredStatus);
    expect(host.passedOn).toHaveLength(1);
    expect(host.passedOn[0]).toBe(request);
    expect(host.savedChallenges).toEqual([]);
  });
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
    const host = createPasskeyHost();

    const reply = await readJsonReply(await host.send(request()));

    expect(reply).toEqual({ status: 401, body: { error: 'Unauthorized' } });
  },
);

test('validateUsername gets the event and can refuse a sign-up by someone who is signed in', async () => {
  const validateUsername = vi.fn<NonNullable<Config['validateUsername']>>((_username, event) =>
    event.sharedMap.get(sessionKey) === 'user-1' ? 'You are signed in' : null,
  );
  const onRegistered = vi.fn<Config['onRegistered']>(() => new Response('registered'));
  const host = createPasskeyHost({ validateUsername, onRegistered });
  const refusal = { status: 400, body: { error: 'You are signed in' } };

  const start = getRequest(`${registerPath}?username=ada`, 'user-1');
  expect(await readJsonReply(await host.send(start))).toEqual(refusal);
  expect(validateUsername.mock.calls[0]?.[1].request).toBe(start);
  expect(host.savedChallenges).toEqual([]);

  // The visitor started without a session and finishes with one.
  const { request } = await host.prepareRegistration();
  const finish = new Request(request, { headers: postHeaders('user-1') });
  expect(await readJsonReply(await host.send(finish))).toEqual(refusal);
  expect(validateUsername.mock.lastCall?.[1].request).toBe(finish);
  expect(onRegistered).not.toHaveBeenCalled();
});

describe('with the app base path /app/', () => {
  afterEach(() => {
    setBasePathname('/');
  });

  test('a basePath that includes it works, and the default path does not match', async () => {
    setBasePathname('/app/');
    const host = createPasskeyHost({ basePath: '/app/api/auth' });

    const credential = await host.register();
    const signIn = await host.prepareAuthentication(credential);
    const signedIn = await host.send(signIn.request);

    expect(signedIn.status).toBe(200);
    expect(host.passedOn).toEqual([]);
    const outside = await host.send(getRequest(`${registerPath}?username=ada`));
    expect(outside.status).toBe(unansweredStatus);
    expect(host.passedOn).toHaveLength(1);
  });

  test('the default basePath does not match below the base path', async () => {
    setBasePathname('/app/');
    const host = createPasskeyHost();

    const response = await host.send(getRequest(`/app${registerPath}?username=ada`));

    expect(response.status).toBe(unansweredStatus);
    expect(host.savedChallenges).toEqual([]);
  });
});

const foreignOrigin = 'https://evil.example';

const plainTextPosts = [
  { name: 'from the site', from: origin, checkOrigin: true },
  { name: 'from another origin with checkOrigin off', from: foreignOrigin, checkOrigin: false },
];

test.each(plainTextPosts)(
  "a text/plain POST $name gets core's 415",
  async ({ from, checkOrigin }) => {
    const host = createPasskeyHost();
    const request = new Request(`${origin}${authenticatePath}`, {
      method: 'POST',
      headers: { origin: from, 'content-type': 'text/plain' },
      body: '{}',
    });

    const reply = await readJsonReply(await host.send(request, { checkOrigin }));

    expect(reply).toEqual({
      status: 415,
      body: { error: 'Content-Type must be application/json' },
    });
  },
);

test("a POST with a foreign Origin gets Qwik's 403 and does not reach core", async () => {
  const onAuthenticated = vi.fn<Config['onAuthenticated']>(() => new Response('signed in'));
  const host = createPasskeyHost({ onAuthenticated });
  const signIn = await host.prepareAuthentication(await host.register());
  const taken = host.takenChallenges.length;
  const request = new Request(signIn.request, {
    headers: { ...postHeaders(), origin: foreignOrigin },
  });

  const response = await host.send(request);

  expect(response.status).toBe(403);
  expect(response.headers.get('content-type')).not.toContain('application/json');
  expect(host.takenChallenges).toHaveLength(taken);
  expect(onAuthenticated).not.toHaveBeenCalled();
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
  expect(() => createPasskeyHost(settings)).toThrow(TypeError);
});
