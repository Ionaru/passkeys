import { expect, onTestFinished, test, vi } from 'vitest';

import {
  PasskeyAlreadyRegistered,
  PasskeyChallengeInvalid,
  PasskeyChallengeNotOwned,
  PasskeyCredentialIdTooLong,
  PasskeyMissingCredentialId,
  PasskeyNoneRegistered,
  PasskeyUnknownCredential,
  PasskeyVerificationFailed,
} from '@ionaru/passkeys/server';

import {
  addPasskeyPath,
  authenticatePath,
  createRouteClient,
  getRequest,
  libraryReply,
  postRequest,
  readReply,
  refusedBodies,
  registerPath,
  sessionUser,
} from './test-support/route-client.ts';
import type { FaultPoint, FinishEndpoint, PreparedFinish } from './test-support/route-client.ts';

const secret = 'secret-database-password';
const internalError = libraryReply(500, { error: 'Internal server error' });

type Client = ReturnType<typeof createRouteClient>;
type Endpoint = `${'GET' | 'POST'} ${FinishEndpoint}`;

/** Does what has to happen before the request, and returns the request that is ready to be sent. */
const arrange = async (
  client: Client,
  endpoint: Endpoint,
): Promise<{ request: Request; sessionUserId: string | null }> => {
  const post = (prepared: PreparedFinish) => ({
    request: postRequest(prepared.path, prepared.body),
    sessionUserId: prepared.sessionUserId,
  });
  switch (endpoint) {
    case 'GET register': {
      return { request: getRequest(`${registerPath}?username=ada`), sessionUserId: null };
    }
    case 'GET add-passkey': {
      client.memory.usernames.set(sessionUser, 'ada');
      return { request: getRequest(addPasskeyPath), sessionUserId: sessionUser };
    }
    case 'GET authenticate': {
      await client.register();
      return { request: getRequest(authenticatePath), sessionUserId: null };
    }
    case 'POST register': {
      return post(await client.prepare('register'));
    }
    case 'POST add-passkey': {
      return post(await client.prepare('add-passkey'));
    }
    case 'POST authenticate': {
      return post(await client.prepare('authenticate'));
    }
  }
};

const faultPoints: { endpoint: Endpoint; points: FaultPoint[] }[] = [
  { endpoint: 'GET register', points: ['validateUsername', 'saveChallenge'] },
  {
    endpoint: 'POST register',
    points: ['validateUsername', 'takeChallenge', 'findPasskey', 'onRegistered'],
  },
  {
    endpoint: 'GET add-passkey',
    points: ['getSessionUserId', 'findUsername', 'listPasskeys', 'saveChallenge'],
  },
  {
    endpoint: 'POST add-passkey',
    points: ['getSessionUserId', 'takeChallenge', 'findPasskey', 'createPasskey'],
  },
  { endpoint: 'GET authenticate', points: ['hasAnyPasskeys', 'saveChallenge'] },
  {
    endpoint: 'POST authenticate',
    points: ['takeChallenge', 'findPasskey', 'updateCounter', 'onAuthenticated'],
  },
];

const faultCases = faultPoints.flatMap(({ endpoint, points }) =>
  points.map((point) => ({ endpoint, point })),
);

const expectNoSecret = async (response: Response): Promise<void> => {
  expect(await response.clone().text()).not.toContain(secret);
  expect([...response.headers].flat().join('\n')).not.toContain(secret);
  expect(response.statusText).not.toContain(secret);
};

test.each(faultCases)(
  'an Error thrown by $point on $endpoint is a 500 that tells nothing and is reported as is',
  async ({ endpoint, point }) => {
    const client = createRouteClient();
    const { request, sessionUserId } = await arrange(client, endpoint);
    const failure = new Error(secret, { cause: new Error(secret) });
    client.faults.set(point, failure);

    const response = await client.send(request, sessionUserId);

    await expectNoSecret(response);
    expect(await readReply(response)).toEqual(internalError);
    expect(client.reports).toHaveLength(1);
    expect(client.reports[0]?.error).toBe(failure);
    expect(client.reports[0]?.request).toBe(request);
  },
);

const nonErrors = [
  { name: 'a string', thrown: secret },
  { name: 'undefined', thrown: undefined },
];

const nonErrorCases = faultPoints.flatMap(({ endpoint, points }) =>
  nonErrors.map((nonError) => ({ endpoint, point: points.at(-1) as FaultPoint, ...nonError })),
);

test.each(nonErrorCases)(
  '$name thrown by $point on $endpoint is a 500 that tells nothing',
  async ({ endpoint, point, thrown }) => {
    const client = createRouteClient();
    const { request, sessionUserId } = await arrange(client, endpoint);
    client.faults.set(point, thrown);

    const response = await client.send(request, sessionUserId);

    await expectNoSecret(response);
    expect(await readReply(response)).toEqual(internalError);
    expect(client.reports).toHaveLength(1);
    expect(client.reports[0]?.error).toBe(thrown);
  },
);

const passkeyErrors = [
  { ErrorClass: PasskeyChallengeInvalid, status: 400, error: 'Invalid challenge' },
  {
    ErrorClass: PasskeyChallengeNotOwned,
    status: 401,
    error: 'Challenge does not belong to the signed-in user',
  },
  { ErrorClass: PasskeyMissingCredentialId, status: 401, error: 'Missing credential id' },
  { ErrorClass: PasskeyCredentialIdTooLong, status: 401, error: 'Credential ID too long' },
  { ErrorClass: PasskeyVerificationFailed, status: 401, error: 'Auth verification failed' },
  { ErrorClass: PasskeyUnknownCredential, status: 404, error: 'Unknown credential' },
  { ErrorClass: PasskeyNoneRegistered, status: 404, error: 'No passkeys registered' },
  { ErrorClass: PasskeyAlreadyRegistered, status: 409, error: 'Credential already registered' },
];

test.each(passkeyErrors)(
  '$ErrorClass.name thrown by a hook gets its fixed text and nothing of its cause',
  async ({ ErrorClass, status, error }) => {
    const client = createRouteClient();
    const prepared = await client.prepareAuthentication();
    const cause = new Error(secret);
    const failure = new ErrorClass({ cause });
    failure.message = secret;
    client.faults.set('onAuthenticated', failure);

    const response = await client.finish(prepared);

    await expectNoSecret(response);
    expect(await readReply(response)).toEqual(
      libraryReply(status, { _tag: ErrorClass.name, error }),
    );
    expect(client.reports).toHaveLength(1);
    expect(client.reports[0]?.error).toBeInstanceOf(ErrorClass);
    expect(client.reports[0]?.error).toHaveProperty('cause', cause);
  },
);

const verificationTexts: { endpoint: Endpoint; point: FaultPoint; error: string }[] = [
  { endpoint: 'POST register', point: 'onRegistered', error: 'Registration verification failed' },
  {
    endpoint: 'POST add-passkey',
    point: 'createPasskey',
    error: 'Registration verification failed',
  },
  { endpoint: 'POST authenticate', point: 'findPasskey', error: 'Auth verification failed' },
];

test.each(verificationTexts)(
  'PasskeyVerificationFailed thrown by $point on $endpoint gets the text of that endpoint',
  async ({ endpoint, point, error }) => {
    const client = createRouteClient();
    const { request, sessionUserId } = await arrange(client, endpoint);
    client.faults.set(point, new PasskeyVerificationFailed({ cause: new Error(secret) }));

    const response = await client.send(request, sessionUserId);

    await expectNoSecret(response);
    expect(await readReply(response)).toEqual(
      libraryReply(401, { _tag: 'PasskeyVerificationFailed', error }),
    );
  },
);

test('a verification failure of the library is reported with its cause and the request', async () => {
  const client = createRouteClient();
  const prepared = await client.prepareRegistration('ada', { origin: 'https://other.example' });
  const request = postRequest(prepared.path, prepared.body);

  await client.send(request);

  expect(client.reports).toHaveLength(1);
  expect(client.reports[0]?.error).toBeInstanceOf(PasskeyVerificationFailed);
  expect(client.reports[0]?.error).toHaveProperty('cause', expect.any(Error));
  expect(client.reports[0]?.request).toBe(request);
});

test('a missing session is not reported', async () => {
  const client = createRouteClient();

  await client.send(getRequest(addPasskeyPath));
  await client.send(postRequest(addPasskeyPath, {}));

  expect(client.reports).toEqual([]);
});

const refusedUsername = 'That name is taken';

const answeredWithoutRethrow: {
  name: string;
  status: number;
  request: () => Request;
  sessionUserId: string | null;
}[] = [
  ...[registerPath, addPasskeyPath, authenticatePath].flatMap((path) =>
    refusedBodies.map((refused) => ({
      name: `${refused.name} sent to ${path}`,
      status: refused.status,
      request: () => refused.request(path),
      sessionUserId: sessionUser,
    })),
  ),
  {
    name: 'a username refused on GET register',
    status: 400,
    request: () => getRequest(`${registerPath}?username=ada`),
    sessionUserId: null,
  },
  {
    name: 'a username refused on POST register',
    status: 400,
    request: () =>
      postRequest(registerPath, { challengeId: 'unknown', username: 'ada', credential: {} }),
    sessionUserId: null,
  },
  {
    name: 'a missing session on GET add-passkey',
    status: 401,
    request: () => getRequest(addPasskeyPath),
    sessionUserId: null,
  },
  {
    name: 'a missing session on POST add-passkey',
    status: 401,
    request: () => postRequest(addPasskeyPath, {}),
    sessionUserId: null,
  },
];

test.each(answeredWithoutRethrow)(
  'rethrow is not asked about $name, which is still answered',
  async ({ status, request, sessionUserId }) => {
    const rethrow = vi.fn<(error: unknown) => boolean>(() => true);
    const client = createRouteClient({ rethrow, validateUsername: () => refusedUsername });

    const response = await client.send(request(), sessionUserId);

    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(rethrow).not.toHaveBeenCalled();
    expect(client.reports).toEqual([]);
  },
);

const failures: {
  name: string;
  thrown: Error;
  status: number;
}[] = [
  { name: 'a server fault', thrown: new Error(secret), status: 500 },
  {
    name: 'a ceremony failure',
    thrown: new PasskeyAlreadyRegistered({ cause: new Error(secret) }),
    status: 409,
  },
];

const brokenReporters: { name: string; onError: () => void | Promise<void> }[] = [
  { name: 'never settles', onError: () => new Promise<void>(() => undefined) },
  {
    name: 'throws',
    onError: () => {
      throw new Error('The reporter failed');
    },
  },
  {
    name: 'rejects',
    onError: async () => {
      throw new Error('The reporter failed');
    },
  },
];

const reporterCases = brokenReporters.flatMap((reporter) =>
  failures.map((failure) => ({
    reporter: reporter.name,
    onError: reporter.onError,
    failure: failure.name,
    thrown: failure.thrown,
    status: failure.status,
  })),
);

test.each(reporterCases)(
  'an onError that $reporter leaves the response to $failure as it was',
  async ({ onError, thrown, status }) => {
    const reporter = vi.fn<() => void | Promise<void>>(onError);
    const client = createRouteClient({ onError: reporter });
    const prepared = await client.prepareRegistration();
    client.faults.set('onRegistered', thrown);

    const response = await client.finish(prepared);

    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain(secret);
    expect(reporter).toHaveBeenCalledOnce();
    // Long enough for Node to notice a rejection that nothing handles, which fails the run.
    await new Promise((resolve) => setTimeout(resolve, 20));
  },
  2000,
);

const spyOnConsole = () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  onTestFinished(() => {
    error.mockRestore();
    warn.mockRestore();
  });
  return { error, warn };
};

/** Lets a registration fail because `onRegistered` throws, with the library's own reporter. */
const failWithDefaultReporter = async (thrown: unknown) => {
  const client = createRouteClient({ useDefaultReporter: true });
  const prepared = await client.prepareRegistration();
  client.faults.set('onRegistered', thrown);
  const consoleSpies = spyOnConsole();
  await client.finish(prepared);
  return consoleSpies;
};

test('the default reporter writes a server fault to console.error', async () => {
  const failure = new Error('The database is gone');

  const { error, warn } = await failWithDefaultReporter(failure);

  expect(error).toHaveBeenCalledOnce();
  expect(error.mock.calls.flat()).toContain(failure);
  expect(warn).not.toHaveBeenCalled();
});

test('the default reporter warns once with the status, tag and cause of a ceremony failure', async () => {
  const thrown = new PasskeyAlreadyRegistered({ cause: new Error('Unique constraint violated') });

  const { error, warn } = await failWithDefaultReporter(thrown);

  expect(warn).toHaveBeenCalledExactlyOnceWith(
    'passkeys: 409 PasskeyAlreadyRegistered: Unique constraint violated',
  );
  expect(error).not.toHaveBeenCalled();
});

const controlCharacters = [
  { name: 'a line feed', character: '\n' },
  { name: 'a carriage return', character: '\r' },
  { name: 'a tab', character: '\t' },
  { name: 'a null character', character: '\u0000' },
  { name: 'an escape', character: '\u001B' },
  { name: 'a delete character', character: '\u007F' },
  { name: 'a line separator', character: '\u2028' },
  { name: 'a paragraph separator', character: '\u2029' },
];

test.each(controlCharacters)(
  'the default reporter writes $name in a cause as a space',
  async ({ character }) => {
    const thrown = new PasskeyAlreadyRegistered({ cause: new Error(`one${character}two`) });

    const { warn } = await failWithDefaultReporter(thrown);

    expect(warn).toHaveBeenCalledExactlyOnceWith('passkeys: 409 PasskeyAlreadyRegistered: one two');
  },
);

test('the default reporter replaces every line break and control character in a cause', async () => {
  const thrown = new PasskeyAlreadyRegistered({
    cause: new Error('one\ntwo\nthree\rfour\u2028five\u2028six\u2029seven\u2029eight'),
  });

  const { warn } = await failWithDefaultReporter(thrown);

  expect(warn).toHaveBeenCalledExactlyOnceWith(
    'passkeys: 409 PasskeyAlreadyRegistered: one two three four five six seven eight',
  );
});

test('the default reporter cuts a cause to 300 characters', async () => {
  const thrown = new PasskeyAlreadyRegistered({
    cause: new Error(`${'a'.repeat(300)}${'b'.repeat(50)}`),
  });

  const { warn } = await failWithDefaultReporter(thrown);

  expect(warn).toHaveBeenCalledExactlyOnceWith(
    `passkeys: 409 PasskeyAlreadyRegistered: ${'a'.repeat(300)}`,
  );
});

test('the default reporter warns about a challenge of another user without a cause', async () => {
  const client = createRouteClient({ useDefaultReporter: true });
  const prepared = await client.prepareAddPasskey();
  const { error, warn } = spyOnConsole();

  await client.finish({ ...prepared, sessionUserId: 'user-2' });

  expect(warn).toHaveBeenCalledExactlyOnceWith('passkeys: 401 PasskeyChallengeNotOwned');
  expect(error).not.toHaveBeenCalled();
});

const quietErrors = passkeyErrors.filter(
  ({ ErrorClass }) => ErrorClass !== PasskeyChallengeNotOwned,
);

test.each(quietErrors)(
  'the default reporter logs nothing for $ErrorClass.name without a cause',
  async ({ ErrorClass }) => {
    const { error, warn } = await failWithDefaultReporter(new ErrorClass());

    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  },
);

test.each(faultCases)(
  'an error of $point on $endpoint that rethrow accepts leaves handle as is, unreported',
  async ({ endpoint, point }) => {
    const failure = new Error('The host handles this one');
    const rethrow = vi.fn<(error: unknown) => boolean>((error) => error === failure);
    const client = createRouteClient({ rethrow });
    const { request, sessionUserId } = await arrange(client, endpoint);
    client.faults.set(point, failure);

    await expect(client.send(request, sessionUserId)).rejects.toBe(failure);

    expect(rethrow).toHaveBeenCalledWith(failure);
    expect(client.reports).toEqual([]);
  },
);

test('a ceremony failure that rethrow accepts leaves handle as is, unreported', async () => {
  const failure = new PasskeyAlreadyRegistered();
  const client = createRouteClient({ rethrow: (error) => error === failure });
  const prepared = await client.prepareRegistration();
  client.faults.set('onRegistered', failure);

  await expect(client.finish(prepared)).rejects.toBe(failure);

  expect(client.reports).toEqual([]);
});

test('an error that rethrow does not accept is answered and reported as usual', async () => {
  const failure = new Error('Not one for the host');
  const client = createRouteClient({ rethrow: () => false });
  const prepared = await client.prepareRegistration();
  client.faults.set('onRegistered', failure);

  const reply = await readReply(await client.finish(prepared));

  expect(reply).toEqual(internalError);
  expect(client.reports.map((report) => report.error)).toEqual([failure]);
});

test('a PasskeyError of a second copy of the library gets its own status and tag', async () => {
  vi.resetModules();
  const secondCopy = await import('./errors.ts');
  const failure = new secondCopy.PasskeyAlreadyRegistered();
  expect(failure).not.toBeInstanceOf(PasskeyAlreadyRegistered);
  const client = createRouteClient();
  const prepared = await client.prepareRegistration();
  client.faults.set('onRegistered', failure);

  const reply = await readReply(await client.finish(prepared));

  expect(reply).toEqual(
    libraryReply(409, { _tag: 'PasskeyAlreadyRegistered', error: 'Credential already registered' }),
  );
});

test.each([
  {
    name: 'an error with an unknown _tag',
    failure: Object.assign(new Error('x'), { _tag: 'Other' }),
  },
  {
    name: 'an error with an inherited key as _tag',
    failure: Object.assign(new Error('x'), { _tag: 'toString' }),
  },
  { name: 'an object that is no error', failure: { _tag: 'PasskeyAlreadyRegistered' } },
])('$name stays a server fault', async ({ failure }) => {
  const client = createRouteClient();
  const prepared = await client.prepareRegistration();
  client.faults.set('onRegistered', failure);

  const reply = await readReply(await client.finish(prepared));

  expect(reply).toEqual(internalError);
});

test('an error with only a known _tag gets the status of that tag', async () => {
  const client = createRouteClient();
  const prepared = await client.prepareRegistration();
  const failure = Object.assign(new Error('Without a status'), {
    _tag: 'PasskeyAlreadyRegistered',
  });
  client.faults.set('onRegistered', failure);

  expect((await client.finish(prepared)).status).toBe(409);
});
