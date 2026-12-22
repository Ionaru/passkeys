import { expect, onTestFinished, test, vi } from 'vitest';

import type { PasskeyConfig } from '@ionaru/qwik-passkeys/server';

import { storePasskey } from '../../../core/src/server/test-support/adapter-host.ts';
import {
  addPasskeyPath,
  authenticatePath,
  origin,
  registerPath,
} from '../../../core/src/server/test-support/route-client.ts';
import {
  createPasskeyHost,
  getRequest,
  postHeaders,
  postRequest,
} from '../test-support/passkey-host.ts';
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
    storePasskey(host.memory, 'user-1');

    const response = await host.send(request());

    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(host.passedOn).toEqual([]);
  },
);

test('a visitor registers, signs in and adds a passkey', async () => {
  const host = createPasskeyHost();

  const credential = await host.register();
  const signIn = await host.prepareAuthentication(credential);
  const signedIn = await readJsonReply(await host.send(signIn.request));
  const userId = host.memory.passkeys.get(credential.id)?.userId ?? 'no passkey was stored';

  expect(signedIn).toEqual({ status: 200, body: { user: { userId } } });

  // The signed-in user comes from what the earlier plugin put in `event.sharedMap`.
  const addition = await host.prepareAddPasskey(userId);
  const added = await readJsonReply(await host.send(addition.request));

  expect(added).toEqual({ status: 201, body: { ok: true, credentialId: addition.credential.id } });
  expect(host.passedOn).toEqual([]);
});

test('the client gets the cookies and headers of the event and of the response of a hook', async () => {
  const host = createPasskeyHost({
    onAuthenticated: (_userId, event) => {
      event.cookie.set('from-event', 'one', { path: '/' });
      event.cookie.set('shared', 'event', { path: '/' });
      event.headers.set('x-from-event', 'yes');
      const headers = new Headers({ 'x-from-response': 'yes' });
      headers.append('set-cookie', 'from-response=two; Path=/; HttpOnly');
      headers.append('set-cookie', 'shared=response; Path=/');
      return new Response('from the hook', { status: 202, headers });
    },
  });
  const signIn = await host.prepareAuthentication(await host.register());

  const response = await host.send(signIn.request);

  expect(response.status).toBe(202);
  expect(await response.text()).toBe('from the hook');
  expect(response.headers.get('x-from-event')).toBe('yes');
  expect(response.headers.get('x-from-response')).toBe('yes');
  expect(cookiePairs(response)).toEqual(['from-event=one', 'from-response=two', 'shared=response']);
  expect(response.headers.getSetCookie()).toContain('from-response=two; Path=/; HttpOnly');
  expect(response.headers.get('cache-control')).toBeNull();
});

const cacheSettings = [
  { after: 'no earlier header', earlier: {}, expected: 'no-store' },
  {
    after: 'an earlier public, max-age=60',
    earlier: { cacheControl: 'public, max-age=60' },
    expected: 'public, max-age=60, no-store',
  },
];

test.each(cacheSettings)(
  "an answer of core has the Cache-Control '$expected' with $after",
  async ({ earlier, expected }) => {
    const host = createPasskeyHost({}, earlier);

    const response = await host.send(getRequest(`${registerPath}?username=ada`));

    expect(response.headers.get('cache-control')).toBe(expected);
  },
);

const thrownAfterACookie = [
  {
    kind: "core's 500",
    thrown: (): unknown => new Error('the database is down'),
    status: 500,
  },
  {
    kind: "Qwik's 403",
    thrown: (event: Event): unknown => event.error(403, 'Members only'),
    status: 403,
  },
];

test.each(thrownAfterACookie)(
  'a cookie that a hook set before it threw is still sent with $kind',
  async ({ thrown, status }) => {
    const host = createPasskeyHost({
      onError: () => undefined,
      onRegistered: (_verified, event) => {
        event.cookie.set('session', 'planted', { path: '/' });
        throw thrown(event);
      },
    });
    const { request } = await host.prepareRegistration();

    const response = await host.send(request);

    expect(response.status).toBe(status);
    expect(cookiePairs(response)).toEqual(['session=planted']);
  },
);

/** A request to add a passkey runs `getSessionUserId` first, so this throws what a hook would. */
const hostThatThrows = (
  thrown: (event: Event) => unknown,
  onError: NonNullable<Config['onError']>,
) =>
  createPasskeyHost({
    onError,
    getSessionUserId: (event) => {
      throw thrown(event);
    },
  });

test('a redirect thrown by a hook reaches the client', async () => {
  const onError = vi.fn<NonNullable<Config['onError']>>();
  const host = hostThatThrows((event) => event.redirect(302, '/x'), onError);

  const response = await host.send(getRequest(addPasskeyPath));

  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/x');
  expect(onError).not.toHaveBeenCalled();
});

test("event.error thrown by a hook gets Qwik's own answer", async () => {
  const onError = vi.fn<NonNullable<Config['onError']>>();
  const host = hostThatThrows((event) => event.error(403, 'Members only'), onError);

  const response = await host.send(getRequest(addPasskeyPath));

  expect(response.status).toBe(403);
  expect(response.headers.get('content-type')).not.toContain('application/json');
  expect(await response.text()).toContain('Members only');
  expect(onError).not.toHaveBeenCalled();
});

const otherErrors = [
  { kind: 'an error', error: new Error('database at 10.0.0.1 is down') },
  {
    kind: 'an error with status and data',
    error: Object.assign(new Error('database at 10.0.0.1 is down'), {
      status: 403,
      data: 'database at 10.0.0.1',
    }),
  },
];

test.each(otherErrors)(
  '$kind thrown by a hook is answered with 500 and reported to onError',
  async ({ error }) => {
    const onError = vi.fn<NonNullable<Config['onError']>>();
    const host = hostThatThrows(() => error, onError);
    const request = getRequest(addPasskeyPath);

    const reply = await readJsonReply(await host.send(request));

    expect(reply).toEqual({ status: 500, body: { error: 'Internal server error' } });
    expect(onError).toHaveBeenCalledExactlyOnceWith(error, request);
  },
);

const answeredByTheHook: { afterwards: string; onRegistered: (event: Event) => unknown }[] = [
  { afterwards: 'throws the result', onRegistered: (event) => event.json(418, { teapot: true }) },
  {
    afterwards: 'throws another error',
    onRegistered: (event) => {
      event.json(418, { teapot: true });
      return new Error('failed after the answer');
    },
  },
];

test.each(answeredByTheHook)(
  'a hook that answers with event.json and $afterwards gives the client that answer, once',
  async ({ onRegistered }) => {
    const host = createPasskeyHost({
      onError: () => undefined,
      onRegistered: (_verified, event) => {
        throw onRegistered(event);
      },
    });
    const { request } = await host.prepareRegistration();

    // `send` rejects when a second response is attempted.
    const reply = await readJsonReply(await host.send(request));

    expect(reply).toEqual({ status: 418, body: { teapot: true } });
  },
);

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
  { name: 'HEAD on an endpoint', method: 'HEAD', path: `${registerPath}?username=ada` },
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
    storePasskey(host.memory, 'user-1');
    const request = new Request(`${origin}${path}`, {
      method,
      headers: { ...postHeaders('user-1'), ...headers },
    });

    const response = await host.send(request);

    expect(response.status).toBe(unansweredStatus);
    expect(host.passedOn).toHaveLength(1);
    expect(host.passedOn[0]).toBe(request);
    expect(host.saveChallenge).not.toHaveBeenCalled();
  },
);

// Qwik's Vite plugin sets this global from the `trailingSlash` setting of the app.
test("in an app without trailing slashes, Qwik's route URL below an endpoint goes on to the next plugin", async () => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  vi.stubGlobal('__NO_TRAILING_SLASH__', true);
  const host = createPasskeyHost();
  const request = getRequest(`${registerPath}/q-route.json?username=ada`);

  const response = await host.send(request);

  expect(response.status).toBe(unansweredStatus);
  expect(host.passedOn).toHaveLength(1);
  expect(host.passedOn[0]).toBe(request);
  expect(host.saveChallenge).not.toHaveBeenCalled();
});

test('with the app base path /app/, a basePath that includes it works and the default path does not match', async () => {
  onTestFinished(() => {
    setBasePathname('/');
  });
  setBasePathname('/app/');
  const host = createPasskeyHost({ basePath: '/app/api/auth' });

  await host.register();

  expect(host.passedOn).toEqual([]);
  const outside = await host.send(getRequest(`${registerPath}?username=ada`));
  expect(outside.status).toBe(unansweredStatus);
  expect(host.passedOn).toHaveLength(1);
});

test('with the app base path /app/, the default basePath does not match below it', async () => {
  onTestFinished(() => {
    setBasePathname('/');
  });
  setBasePathname('/app/');
  const host = createPasskeyHost();

  const response = await host.send(getRequest(`/app${registerPath}?username=ada`));

  expect(response.status).toBe(unansweredStatus);
  expect(host.saveChallenge).not.toHaveBeenCalled();
});

const foreignOrigin = 'https://evil.example';

test("with Qwik's origin check off, a text/plain POST from another origin still gets core's 415", async () => {
  const host = createPasskeyHost();
  const request = new Request(`${origin}${authenticatePath}`, {
    method: 'POST',
    headers: { origin: foreignOrigin, 'content-type': 'text/plain' },
    body: '{}',
  });

  const reply = await readJsonReply(await host.send(request, { checkOrigin: false }));

  expect(reply).toEqual({ status: 415, body: { error: 'Content-Type must be application/json' } });
});

test("a POST with a foreign Origin gets Qwik's 403 and does not reach core", async () => {
  const host = createPasskeyHost();
  const request = new Request(postRequest(authenticatePath, {}), {
    headers: { ...postHeaders(), origin: foreignOrigin },
  });

  const response = await host.send(request);

  // Core answers JSON, and would answer this empty body with a 400.
  expect(response.status).toBe(403);
  expect(response.headers.get('content-type')).not.toContain('application/json');
});

test('Security: passkeyAuth without an expectedOrigin throws a TypeError at once', () => {
  // A JavaScript caller can leave it out.
  const settings = { expectedOrigin: undefined as unknown as string };

  expect(() => createPasskeyHost(settings)).toThrow(TypeError);
});
