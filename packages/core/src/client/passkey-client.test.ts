import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from '@simplewebauthn/browser';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/browser';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { passkeyErrorStatus } from '../api/mod.ts';
import { PasskeyFailure, toPasskeyFailure } from './browser-ceremony.ts';
import { createPasskeyClient, PasskeyRequestError } from './passkey-client.ts';
import type { PasskeyClient, PasskeyClientConfig } from './passkey-client.ts';

vi.mock('@simplewebauthn/browser', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/browser')>()),
  browserSupportsWebAuthn: vi.fn<typeof browserSupportsWebAuthn>(),
  startRegistration: vi.fn<typeof startRegistration>(),
  startAuthentication: vi.fn<typeof startAuthentication>(),
}));

const registrationCredential = { id: 'registered' } as RegistrationResponseJSON;
const authenticationCredential = { id: 'authenticated' } as AuthenticationResponseJSON;
const options = { challenge: 'challenge-text' };
const begun = { challengeId: 'challenge-1', options };

/** Everything that happened, in order. */
let events: string[] = [];
let requests: { url: string; settings: RequestInit | undefined }[] = [];
let answers: Response[] = [];

beforeEach(() => {
  events = [];
  requests = [];
  answers = [];
  vi.stubGlobal('fetch', async (input: string | URL, settings?: RequestInit) => {
    const url = String(input);
    events.push(`${settings?.method ?? 'GET'} ${url}`);
    requests.push({ url, settings });
    const answer = answers.shift();
    if (answer === undefined) {
      throw new Error(`Unexpected request to ${url}`);
    }
    return answer;
  });
  vi.mocked(browserSupportsWebAuthn).mockReset().mockReturnValue(true);
  vi.mocked(startRegistration)
    .mockReset()
    .mockImplementation(async () => {
      events.push('startRegistration');
      return registrationCredential;
    });
  vi.mocked(startAuthentication)
    .mockReset()
    .mockImplementation(async () => {
      events.push('startAuthentication');
      return authenticationCredential;
    });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const rejectionOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error('The promise resolved instead of rejecting.');
    },
    (error: unknown) => error,
  );

const ceremonies = [
  {
    method: 'register',
    run: (client: PasskeyClient) => client.register('ann & eve=1#'),
    beginUrl: '/api/auth/register?username=ann%20%26%20eve%3D1%23',
    finishUrl: '/api/auth/register',
    prompt: 'startRegistration',
    browserCall: vi.mocked(startRegistration),
    body: {
      challengeId: 'challenge-1',
      username: 'ann & eve=1#',
      credential: registrationCredential,
    },
    result: { userId: 'user-1' },
  },
  {
    method: 'login',
    run: (client: PasskeyClient) => client.login(),
    beginUrl: '/api/auth/authenticate',
    finishUrl: '/api/auth/authenticate',
    prompt: 'startAuthentication',
    browserCall: vi.mocked(startAuthentication),
    body: { challengeId: 'challenge-1', credential: authenticationCredential },
    result: { user: { id: 'user-1', name: 'ann' } },
  },
  {
    method: 'addPasskey',
    run: (client: PasskeyClient) => client.addPasskey(),
    beginUrl: '/api/auth/add-passkey',
    finishUrl: '/api/auth/add-passkey',
    prompt: 'startRegistration',
    browserCall: vi.mocked(startRegistration),
    body: { challengeId: 'challenge-1', credential: registrationCredential },
    result: { credentialId: 'credential-1' },
  },
];

test.each(ceremonies)(
  '$method begins, prompts the browser and finishes, in that order',
  async ({ run, beginUrl, finishUrl, prompt, browserCall, body, result }) => {
    answers = [Response.json(begun), Response.json(result)];

    await expect(run(createPasskeyClient())).resolves.toStrictEqual(result);

    expect(events).toStrictEqual([`GET ${beginUrl}`, prompt, `POST ${finishUrl}`]);
    expect(browserCall.mock.calls).toStrictEqual([[{ optionsJSON: options }]]);
    const finish = requests[1]?.settings;
    expect(new Headers(finish?.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(finish?.body as string)).toStrictEqual(body);
    expect(requests.map((request) => request.settings?.credentials)).toStrictEqual([
      'same-origin',
      'same-origin',
    ]);
  },
);

test.each<[string, PasskeyClientConfig, string, string, string]>([
  [
    'a base path and a register path',
    { basePath: '/auth', paths: { register: '/signup' } },
    '/auth/signup',
    '/auth/authenticate',
    '/auth/add-passkey',
  ],
  ['an empty base path', { basePath: '' }, '/register', '/authenticate', '/add-passkey'],
  [
    'overridden login and add paths',
    { paths: { authenticate: '/sign-in', addPasskey: '/add-key' } },
    '/api/auth/register',
    '/api/auth/sign-in',
    '/api/auth/add-key',
  ],
])(
  'every request follows %s',
  async (_description, config, registerPath, authenticatePath, addPath) => {
    const client = createPasskeyClient(config);
    answers = [1, 2, 3].flatMap(() => [Response.json(begun), Response.json({})]);

    await client.register('ann');
    await client.login();
    await client.addPasskey();

    expect(requests.map((request) => request.url)).toStrictEqual([
      `${registerPath}?username=ann`,
      registerPath,
      authenticatePath,
      authenticatePath,
      addPath,
      addPath,
    ]);
  },
);

test.each(ceremonies)(
  '$method works detached from the client',
  async ({ method, finishUrl, result }) => {
    const { register, login, addPasskey } = createPasskeyClient();
    const detached = {
      register: () => register('ann & eve=1#'),
      login: () => login(),
      addPasskey: () => addPasskey(),
    };
    answers = [Response.json(begun), Response.json(result)];

    await expect(detached[method as keyof typeof detached]()).resolves.toStrictEqual(result);
    expect(events.at(-1)).toBe(`POST ${finishUrl}`);
  },
);

const steps = [
  { step: 'register begin', method: 0, succeeded: false, fallback: 'Could not start registration' },
  { step: 'register finish', method: 0, succeeded: true, fallback: 'Registration failed' },
  { step: 'login begin', method: 1, succeeded: false, fallback: 'Login failed' },
  { step: 'login finish', method: 1, succeeded: true, fallback: 'Verify failed' },
  { step: 'add begin', method: 2, succeeded: false, fallback: 'Could not start' },
  { step: 'add finish', method: 2, succeeded: true, fallback: 'Add passkey failed' },
];

/** Runs the ceremony of a step with `failure` as the answer to that step, and returns the rejection. */
const failStep = async (
  { method, succeeded }: { method: number; succeeded: boolean },
  failure: Response,
): Promise<unknown> => {
  answers = succeeded ? [Response.json(begun), failure] : [failure];
  const ceremony = ceremonies[method] as (typeof ceremonies)[number];
  return rejectionOf(ceremony.run(createPasskeyClient()));
};

test.each(steps)(
  'a failed $step rejects with the error text of the body and the status',
  async (step) => {
    const error = await failStep(step, Response.json({ error: 'No way' }, { status: 418 }));

    expect(error).toBeInstanceOf(PasskeyRequestError);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: 'PasskeyRequestError', message: 'No way', status: 418 });
    expect((error as PasskeyRequestError)._tag).toBeUndefined();
  },
);

test.each(
  steps.flatMap((step) =>
    [
      ['no error text', '{}'],
      ['an empty error text', '{"error":""}'],
      ['an error that is not a string', '{"error":42}'],
      ['a body that is not JSON', '<html>Bad gateway</html>'],
      ['an empty body', ''],
      ['a JSON null body', 'null'],
    ].map(([description, body]) => ({ ...step, description, body })),
  ),
)('a failed $step with $description rejects with the fallback message', async (step) => {
  const error = await failStep(step, new Response(step.body, { status: 502 }));

  expect(error).toBeInstanceOf(PasskeyRequestError);
  expect(error).toMatchObject({ message: `${step.fallback} (502)`, status: 502 });
  expect((error as PasskeyRequestError)._tag).toBeUndefined();
});

test.each(Object.entries(passkeyErrorStatus))(
  'the request error carries the known tag %s',
  async (tag, status) => {
    for (const step of steps) {
      const error = await failStep(step, Response.json({ error: 'No way', _tag: tag }, { status }));

      expect(error).toBeInstanceOf(PasskeyRequestError);
      expect(error).toMatchObject({ _tag: tag, status });
    }
  },
);

test.each<[unknown]>([['toString'], ['constructor'], ['SomethingElse'], [''], [42], [null]])(
  'the request error drops the unknown tag %j',
  async (tag) => {
    for (const step of steps) {
      const error = await failStep(
        step,
        Response.json({ error: 'No way', _tag: tag }, { status: 401 }),
      );

      expect(error).toBeInstanceOf(PasskeyRequestError);
      expect((error as PasskeyRequestError)._tag).toBeUndefined();
    }
  },
);

test.each(ceremonies)(
  '$method starts no browser prompt after a failed begin',
  async ({ run, beginUrl }) => {
    answers = [Response.json({ error: 'No way' }, { status: 401 })];

    await rejectionOf(run(createPasskeyClient()));

    expect(events).toStrictEqual([`GET ${beginUrl}`]);
    expect(startRegistration).not.toHaveBeenCalled();
    expect(startAuthentication).not.toHaveBeenCalled();
  },
);

test.each(
  ceremonies.flatMap((ceremony) =>
    [
      new WebAuthnError({
        message: 'The prompt was dismissed',
        code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
        cause: new DOMException('dismissed', 'NotAllowedError'),
      }),
      new Error('broken'),
    ].map((thrown) => ({ ...ceremony, thrown })),
  ),
)(
  '$method sends no POST and rejects with the browser error itself: $thrown',
  async ({ run, beginUrl, browserCall, thrown }) => {
    answers = [Response.json(begun)];
    browserCall.mockRejectedValue(thrown);

    const error = await rejectionOf(run(createPasskeyClient()));

    expect(error).toBe(thrown);
    expect(events).toStrictEqual([`GET ${beginUrl}`]);
  },
);

test.each(ceremonies)(
  '$method sends nothing in a browser without passkeys and rejects as unsupported',
  async ({ run }) => {
    vi.mocked(browserSupportsWebAuthn).mockReturnValue(false);

    const error = await rejectionOf(run(createPasskeyClient()));

    expect(error).toBeInstanceOf(Error);
    expect(toPasskeyFailure(error)).toBe(PasskeyFailure.Unsupported);
    expect(events).toStrictEqual([]);
  },
);
