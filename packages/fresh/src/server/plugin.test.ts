import { HttpError } from 'fresh';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { PasskeyConfig } from '@ionaru/fresh-passkeys/server';

import { storePasskey } from '../../../core/src/server/test-support/adapter-host.ts';
import {
  addPasskeyPath,
  authenticatePath,
  registerPath,
} from '../../../core/src/server/test-support/route-client.ts';
import { createPasskeyApp, getRequest, postRequest } from '../test-support/passkey-app.ts';
import type { AppState } from '../test-support/passkey-app.ts';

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
    name: 'another basePath and other paths',
    settings: {
      basePath: '/auth',
      paths: { register: '/sign-up', addPasskey: '/new-passkey', authenticate: '/sign-in' },
    },
    paths: ['/auth/sign-up', '/auth/new-passkey', '/auth/sign-in'],
    gone: defaultPaths,
  },
];

test.each(endpointSettings)(
  'GET and POST exist on the three endpoints, and only there, with $name',
  async ({ settings, paths, gone }) => {
    const host = createPasskeyApp(settings);
    storePasskey(host.memory, 'user-1');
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

test('a visitor registers, signs in and adds a passkey, and the response of a hook is passed on as is', async () => {
  const signedInResponse = new Response('signed in');
  const host = createPasskeyApp({ onAuthenticated: () => signedInResponse });

  const credential = await host.register();
  const signIn = await host.prepareAuthentication(credential);
  expect(await host.send(signIn.request)).toBe(signedInResponse);

  // The signed-in user comes from what the middleware put in the state.
  const userId = host.memory.passkeys.get(credential.id)?.userId ?? 'no passkey was stored';
  const addition = await host.prepareAddPasskey(userId);
  const added = await readJsonReply(await host.send(addition.request));

  expect(added).toEqual({ status: 201, body: { ok: true, credentialId: addition.credential.id } });
});

test('Fresh answers an HttpError thrown by a hook as it does for a plain handler', async () => {
  const error = new HttpError(403, 'Members only');
  const onError = vi.fn<NonNullable<Config['onError']>>();
  const host = createPasskeyApp(
    {
      onError,
      getSessionUserId: () => {
        throw error;
      },
    },
    {
      after: (app) => {
        app.get('/plain', () => {
          throw error;
        });
      },
    },
  );

  const expected = await readReply(await host.send(getRequest('/plain')));
  const reply = await readReply(await host.send(getRequest(addPasskeyPath)));

  expect(reply).toEqual(expected);
  expect(onError).not.toHaveBeenCalled();
});

test('another error thrown by a hook is answered with 500 and reported to onError', async () => {
  const error = new Error('database at 10.0.0.1 is down');
  const onError = vi.fn<NonNullable<Config['onError']>>();
  const host = createPasskeyApp({
    onError,
    getSessionUserId: () => {
      throw error;
    },
  });
  const request = getRequest(addPasskeyPath);

  const reply = await readJsonReply(await host.send(request));

  expect(reply).toEqual({ status: 500, body: { error: 'Internal server error' } });
  expect(onError).toHaveBeenCalledExactlyOnceWith(error, request);
});

test('Security: passkeyAuth without an expectedOrigin throws a TypeError at once', () => {
  // A JavaScript caller can leave it out.
  const settings = { expectedOrigin: undefined as unknown as string };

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
