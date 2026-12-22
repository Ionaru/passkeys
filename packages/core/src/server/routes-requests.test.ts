import { expect, test, vi } from 'vitest';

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
  refusedBodies,
  registerPath,
  sessionUser,
} from './test-support/route-client.ts';
import type { FinishEndpoint, HostContext } from './test-support/route-client.ts';

type Options = PasskeyRoutesOptions<HostContext>;

const endpoints: { endpoint: FinishEndpoint; shapeText: string }[] = [
  { endpoint: 'register', shapeText: 'challengeId, username, and credential are required' },
  { endpoint: 'add-passkey', shapeText: 'challengeId and credential are required' },
  { endpoint: 'authenticate', shapeText: 'challengeId and credential are required' },
];

type Body = Record<string, unknown>;

const without = (body: Body, field: string): Body =>
  Object.fromEntries(Object.entries(body).filter(([name]) => name !== field));

const wrongShapes: { name: string; change: (body: Body) => string }[] = [
  {
    name: 'no challengeId',
    change: (body) => JSON.stringify(without(body, 'challengeId')),
  },
  {
    name: 'an empty challengeId',
    change: (body) => JSON.stringify({ ...body, challengeId: '' }),
  },
  {
    name: 'a challengeId that is a number',
    change: (body) => JSON.stringify({ ...body, challengeId: 7 }),
  },
  { name: 'no credential', change: (body) => JSON.stringify(without(body, 'credential')) },
  { name: 'a null credential', change: (body) => JSON.stringify({ ...body, credential: null }) },
  { name: 'an array credential', change: (body) => JSON.stringify({ ...body, credential: [] }) },
  {
    name: 'a string credential',
    change: (body) => JSON.stringify({ ...body, credential: 'credential' }),
  },
  { name: 'a JSON array as body', change: (body) => JSON.stringify([body]) },
  { name: 'a JSON string as body', change: () => '"body"' },
  { name: 'a JSON number as body', change: () => '42' },
  { name: 'an empty JSON string as body', change: () => '""' },
  { name: 'the JSON number 0 as body', change: () => '0' },
  { name: 'JSON false as body', change: () => 'false' },
];

const shapeCases = endpoints.flatMap((endpoint) =>
  wrongShapes.map((shape) => ({ ...endpoint, ...shape })),
);

test.each(shapeCases)(
  'finishing $endpoint with $name is refused and keeps the challenge',
  async ({ endpoint, shapeText, change }) => {
    const client = createRouteClient();
    const prepared = await client.prepare(endpoint);

    const reply = await readReply(
      await client.send(postRequest(prepared.path, change(prepared.body)), prepared.sessionUserId),
    );

    expect(reply).toEqual(libraryReply(400, { error: shapeText }));
    expect(client.reports).toEqual([]);
    expect((await client.finish(prepared)).status).toBe(prepared.successStatus);
  },
);

const wrongUsernames = [
  { name: 'no username', username: undefined },
  { name: 'a username that is a number', username: 7 },
  { name: 'a null username', username: null },
];

test.each(wrongUsernames)(
  'finishing a registration with $name is refused and keeps the challenge',
  async ({ username }) => {
    const client = createRouteClient();
    const prepared = await client.prepareRegistration();

    const reply = await readReply(
      await client.finish({ ...prepared, body: { ...prepared.body, username } }),
    );

    expect(reply).toEqual(
      libraryReply(400, { error: 'challengeId, username, and credential are required' }),
    );
    expect((await client.finish(prepared)).status).toBe(201);
  },
);

const notJson = [
  { name: 'text that is not JSON', text: '{"challengeId":' },
  { name: 'an empty body', text: '' },
  { name: 'JSON null', text: 'null' },
];

const notJsonCases = endpoints.flatMap((endpoint) =>
  notJson.map((body) => ({ ...endpoint, ...body })),
);

test.each(notJsonCases)(
  'finishing $endpoint with $name answers Invalid JSON body and keeps the challenge',
  async ({ endpoint, text }) => {
    const client = createRouteClient();
    const prepared = await client.prepare(endpoint);

    const reply = await readReply(
      await client.send(postRequest(prepared.path, text), prepared.sessionUserId),
    );

    expect(reply).toEqual(libraryReply(400, { error: 'Invalid JSON body' }));
    expect(client.reports).toEqual([]);
    expect((await client.finish(prepared)).status).toBe(prepared.successStatus);
  },
);

test('the shape of a registration body is checked before validateUsername', async () => {
  const validateUsername = vi.fn<(username: string) => string | null>(() => 'Refused');
  const client = createRouteClient({ validateUsername });

  const reply = await readReply(await client.send(postRequest(registerPath, { username: 'ada' })));

  expect(reply).toEqual(
    libraryReply(400, { error: 'challengeId, username, and credential are required' }),
  );
  expect(validateUsername).not.toHaveBeenCalled();
});

test.each([
  { name: 'a blank username', username: '   ', text: 'Username is required' },
  {
    name: 'a username over 256 characters',
    username: 'a'.repeat(257),
    text: 'Username is too long',
  },
])(
  'finishing a registration with $name is refused without asking validateUsername',
  async ({ username, text }) => {
    const validateUsername = vi.fn<(username: string) => null>(() => null);
    const client = createRouteClient({ validateUsername });
    const prepared = await client.prepare('register');
    validateUsername.mockClear();

    const refused = await readReply(
      await client.finish({ ...prepared, body: { ...prepared.body, username } }),
    );

    expect(refused).toEqual(libraryReply(400, { error: text }));
    expect(validateUsername).not.toHaveBeenCalled();
    expect((await client.finish(prepared)).status).toBe(201);
  },
);

test('Security: validateUsername judges the trimmed name when a registration finishes', async () => {
  const validateUsername = vi.fn<(username: string) => null>(() => null);
  const client = createRouteClient({ validateUsername });
  const prepared = await client.prepareRegistration();
  validateUsername.mockClear();

  const response = await client.finish({
    ...prepared,
    body: { ...prepared.body, username: ' ada ' },
  });

  expect(response.status).toBe(201);
  expect(validateUsername).toHaveBeenCalledExactlyOnceWith('ada', { sessionUserId: null });
});

test('validateUsername gets the context when a registration finishes', async () => {
  const client = createRouteClient({
    validateUsername: (_username, context) =>
      context.sessionUserId === null ? null : 'You are already signed in',
  });
  const prepared = await client.prepareRegistration();

  const refused = await readReply(await client.finish({ ...prepared, sessionUserId: 'user-2' }));

  expect(refused).toEqual(libraryReply(400, { error: 'You are already signed in' }));
  expect((await client.finish(prepared)).status).toBe(201);
});

test.each(endpoints)(
  'finishing $endpoint with a body that was read before is a server fault that keeps the challenge',
  async ({ endpoint }) => {
    const client = createRouteClient();
    const prepared = await client.prepare(endpoint);
    const request = postRequest(prepared.path, prepared.body);
    await request.text();

    const reply = await readReply(await client.send(request, prepared.sessionUserId));

    expect(reply).toEqual(libraryReply(500, { error: 'Internal server error' }));
    expect(client.reports).toEqual([
      {
        error: expect.objectContaining({ message: expect.stringMatching(/already read/) }),
        request,
      },
    ]);
    expect((await client.finish(prepared)).status).toBe(prepared.successStatus);
  },
);

test('a body that something else read and let go of is a server fault', async () => {
  const client = createRouteClient();
  const prepared = await client.prepare('register');
  const request = postRequest(prepared.path, prepared.body);
  const reader = request.body?.getReader();
  await reader?.read();
  reader?.releaseLock();

  const response = await client.send(request);

  expect(response.status).toBe(500);
});

test('a body that something else is reading is a server fault', async () => {
  const client = createRouteClient();
  const prepared = await client.prepare('register');
  const request = postRequest(prepared.path, prepared.body);
  request.body?.getReader();

  const response = await client.send(request);

  expect(response.status).toBe(500);
});

test('a username refused when finishing a registration gets its text and keeps the challenge', async () => {
  let refusal: string | null = null;
  const client = createRouteClient({ validateUsername: () => refusal });
  const prepared = await client.prepareRegistration();
  refusal = 'That name is taken';

  const reply = await readReply(await client.finish(prepared));

  expect(reply).toEqual(libraryReply(400, { error: 'That name is taken' }));
  expect(client.reports).toEqual([]);
  refusal = null;
  expect((await client.finish(prepared)).status).toBe(201);
});

test('the media type is checked before the size of the body', async () => {
  const client = createRouteClient();

  const reply = await readReply(
    await client.send(
      postRequest(registerPath, ' '.repeat(65_537), { 'content-type': 'text/plain' }),
    ),
  );

  expect(reply).toEqual(libraryReply(415, { error: 'Content-Type must be application/json' }));
});

test('the size of the body is checked before it is read as JSON', async () => {
  const client = createRouteClient();

  const reply = await readReply(await client.send(postRequest(registerPath, 'x'.repeat(65_537))));

  expect(reply).toEqual(libraryReply(413, { error: 'Request body too large' }));
});

const acceptedMediaTypes = ['application/json; charset=utf-8', 'Application/JSON'];

const acceptedCases = endpoints.flatMap(({ endpoint }) =>
  acceptedMediaTypes.map((contentType) => ({ endpoint, contentType })),
);

test.each(acceptedCases)(
  'finishing $endpoint accepts the content type $contentType',
  async ({ endpoint, contentType }) => {
    const client = createRouteClient();
    const prepared = await client.prepare(endpoint);

    const response = await client.send(
      postRequest(prepared.path, prepared.body, { 'content-type': contentType }),
      prepared.sessionUserId,
    );

    expect(response.status).toBe(prepared.successStatus);
  },
);

const refusedMediaTypes: { name: string; headers: Record<string, string> }[] = [
  { name: 'no content type', headers: {} },
  ...[
    'text/plain',
    'text/plain; application/json',
    'application/x-www-form-urlencoded',
    'application/jsonp',
  ].map((contentType) => ({ name: contentType, headers: { 'content-type': contentType } })),
];

const refusedCases = endpoints.flatMap(({ endpoint }) =>
  refusedMediaTypes.map((mediaType) => ({ endpoint, ...mediaType })),
);

test.each(refusedCases)(
  'finishing $endpoint with $name answers 415 and keeps the challenge',
  async ({ endpoint, headers }) => {
    const client = createRouteClient();
    const prepared = await client.prepare(endpoint);

    const reply = await readReply(
      await client.send(postRequest(prepared.path, prepared.body, headers), prepared.sessionUserId),
    );

    expect(reply).toEqual(libraryReply(415, { error: 'Content-Type must be application/json' }));
    expect(client.reports).toEqual([]);
    expect((await client.finish(prepared)).status).toBe(prepared.successStatus);
  },
);

/** The body as JSON, followed by as many spaces as make it the wanted number of bytes. */
const padded = (body: Body, byteLength: number): string => {
  const text = JSON.stringify(body);
  return text + ' '.repeat(byteLength - new TextEncoder().encode(text).byteLength);
};

const withContentLength = (path: string, text: string): Request =>
  postRequest(path, text, {
    'content-type': 'application/json',
    'content-length': String(new TextEncoder().encode(text).byteLength),
  });

const streamedRequest = (path: string, stream: ReadableStream<Uint8Array>): Request => {
  const requestInit: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: stream,
    duplex: 'half',
  };
  return new Request(new URL(path, origin), requestInit);
};

const inChunks = (path: string, text: string): Request => {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return streamedRequest(
    path,
    new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (offset >= bytes.byteLength) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(offset, offset + 4096));
        offset += 4096;
      },
    }),
  );
};

const transfers = [
  { transfer: 'with a Content-Length', createRequest: withContentLength },
  { transfer: 'as a stream', createRequest: inChunks },
];

const sizeCases = endpoints.flatMap(({ endpoint }) =>
  transfers.map((transfer) => ({ endpoint, ...transfer })),
);

test.each(sizeCases)(
  'finishing $endpoint with 65537 bytes $transfer answers 413 and keeps the challenge',
  async ({ endpoint, createRequest }) => {
    const client = createRouteClient();
    const prepared = await client.prepare(endpoint);

    const reply = await readReply(
      await client.send(
        createRequest(prepared.path, padded(prepared.body, 65_537)),
        prepared.sessionUserId,
      ),
    );

    expect(reply).toEqual(libraryReply(413, { error: 'Request body too large' }));
    expect(client.reports).toEqual([]);
    expect((await client.finish(prepared)).status).toBe(prepared.successStatus);
  },
);

test.each(sizeCases)(
  'finishing $endpoint with exactly 65536 bytes $transfer is read',
  async ({ endpoint, createRequest }) => {
    const client = createRouteClient();
    const prepared = await client.prepare(endpoint);

    const response = await client.send(
      createRequest(prepared.path, padded(prepared.body, 65_536)),
      prepared.sessionUserId,
    );

    expect(response.status).toBe(prepared.successStatus);
  },
);

test('a stream that never ends is abandoned and answered with 413', async () => {
  const client = createRouteClient();
  const chunk = new Uint8Array(4096).fill(0x20);
  let pulledBytes = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      // A guard, so that a reader that never gives up fails the test instead of hanging it.
      if (pulledBytes > 16 * 1024 * 1024) {
        controller.error(new Error('The endless body was read on and on'));
        return;
      }
      pulledBytes += chunk.byteLength;
      controller.enqueue(chunk.slice());
    },
  });

  const reply = await readReply(await client.send(streamedRequest(registerPath, stream)));

  expect(reply).toEqual(libraryReply(413, { error: 'Request body too large' }));
  expect(pulledBytes).toBeLessThan(1024 * 1024);
});

const cancellations: { name: string; cancel: () => void | Promise<void> }[] = [
  { name: 'settles at once', cancel: () => undefined },
  { name: 'never settles', cancel: () => new Promise<void>(() => undefined) },
  {
    name: 'rejects',
    cancel: async () => {
      throw new Error('The source could not be cancelled');
    },
  },
];

test.each(cancellations)(
  'a body over the limit is cancelled and answered with 413 when the cancellation $name',
  async ({ cancel }) => {
    const client = createRouteClient();
    const cancelSource = vi.fn<() => void | Promise<void>>(cancel);
    const chunk = new Uint8Array(4096).fill(0x20);
    let pulledBytes = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        // Ends a body that is read on and on, so that the test cannot hang.
        if (pulledBytes > 1024 * 1024) {
          controller.close();
          return;
        }
        pulledBytes += chunk.byteLength;
        controller.enqueue(chunk.slice());
      },
      cancel: cancelSource,
    });

    const reply = await readReply(await client.send(streamedRequest(registerPath, stream)));

    expect(reply).toEqual(libraryReply(413, { error: 'Request body too large' }));
    expect(cancelSource).toHaveBeenCalledOnce();
    // Long enough for Node to notice a rejection that nothing handles, which fails the run.
    await new Promise((resolve) => setTimeout(resolve, 20));
  },
  2000,
);

const splitCharacters = [
  { name: 'a two-byte character', username: 'é', bytesBeforeSplit: 1 },
  { name: 'a four-byte character', username: '\u{1F600}', bytesBeforeSplit: 1 },
  { name: 'a four-byte character', username: '\u{1F600}', bytesBeforeSplit: 2 },
  { name: 'a four-byte character', username: '\u{1F600}', bytesBeforeSplit: 3 },
];

test.each(splitCharacters)(
  '$name split after byte $bytesBeforeSplit between two chunks of the body is read intact',
  async ({ username, bytesBeforeSplit }) => {
    const client = createRouteClient();
    const prepared = await client.prepareRegistration(username);
    const bytes = new TextEncoder().encode(JSON.stringify(prepared.body));
    // Everything but the username is ASCII, so the first higher byte starts the character.
    const splitAt = bytes.findIndex((byte) => byte > 0x7f) + bytesBeforeSplit;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(bytes.slice(0, splitAt));
        controller.enqueue(bytes.slice(splitAt));
        controller.close();
      },
    });

    const response = await client.send(streamedRequest(prepared.path, stream));

    expect(response.status).toBe(201);
  },
);

test('the body limit counts bytes, not characters', async () => {
  const client = createRouteClient();
  const prepared = await client.prepareRegistration();
  const text = JSON.stringify({ ...prepared.body, padding: 'é'.repeat(33_000) });

  const reply = await readReply(await client.send(postRequest(prepared.path, text)));

  expect(text.length).toBeLessThan(65_536);
  expect(reply).toEqual(libraryReply(413, { error: 'Request body too large' }));
});

test('an expectedOrigin function is not called for any GET request', async () => {
  const expectedOrigin = vi.fn<(request: Request) => string>(() => origin);
  const client = createRouteClient({ expectedOrigin });
  client.memory.usernames.set(sessionUser, 'ada');

  await client.beginRegistration();
  await client.begin(addPasskeyPath, sessionUser);
  // There is no passkey yet, so this one answers 404.
  await client.send(getRequest(authenticatePath));

  expect(expectedOrigin).not.toHaveBeenCalled();
});

test.each(endpoints)(
  'an expectedOrigin function is called once with the request that finishes $endpoint',
  async ({ endpoint }) => {
    const expectedOrigin = vi.fn<(request: Request) => string>(() => origin);
    const client = createRouteClient({ expectedOrigin });
    const prepared = await client.prepare(endpoint);
    expectedOrigin.mockClear();
    const request = postRequest(prepared.path, prepared.body);

    const response = await client.send(request, prepared.sessionUserId);

    expect(response.status).toBe(prepared.successStatus);
    expect(expectedOrigin).toHaveBeenCalledOnce();
    expect(expectedOrigin.mock.calls[0]?.[0]).toBe(request);
  },
);

const originAnswers = [
  { name: 'a promise for the origin', answer: origin },
  { name: 'a promise for a list with the origin', answer: ['https://other.example', origin] },
];

test.each(originAnswers)('an expectedOrigin function may answer with $name', async ({ answer }) => {
  const client = createRouteClient({ expectedOrigin: async () => answer });

  const response = await client.finish(await client.prepareRegistration());

  expect(response.status).toBe(201);
});

test('a response from another origin than a promised one is unauthorized', async () => {
  const client = createRouteClient({ expectedOrigin: async () => 'https://app.example.com' });

  const response = await client.finish(await client.prepareRegistration());

  expect(response.status).toBe(401);
});

const finishPaths = [registerPath, addPasskeyPath, authenticatePath];

const refusedOriginCases = finishPaths.flatMap((path) =>
  refusedBodies.map((refused) => ({ path, ...refused })),
);

test.each(refusedOriginCases)(
  'an expectedOrigin function is not called for $name sent to $path',
  async ({ path, status, request }) => {
    const expectedOrigin = vi.fn<(request: Request) => string>(() => origin);
    const client = createRouteClient({ expectedOrigin });

    const response = await client.send(request(path), sessionUser);

    expect(response.status).toBe(status);
    expect(expectedOrigin).not.toHaveBeenCalled();
  },
);

test('an expectedOrigin function is not called when validateUsername refuses a registration', async () => {
  let refusal: string | null = null;
  const expectedOrigin = vi.fn<(request: Request) => string>(() => origin);
  const client = createRouteClient({ expectedOrigin, validateUsername: () => refusal });
  const prepared = await client.prepareRegistration();
  refusal = 'That name is taken';

  const reply = await readReply(await client.finish(prepared));

  expect(reply).toEqual(libraryReply(400, { error: 'That name is taken' }));
  expect(expectedOrigin).not.toHaveBeenCalled();
});

const originFailure = new Error('The tenant lookup failed');

const brokenOrigins: {
  name: string;
  answer: Extract<Options['expectedOrigin'], (request: Request) => unknown>;
}[] = [
  {
    name: 'throws',
    answer: () => {
      throw originFailure;
    },
  },
  {
    name: 'rejects',
    answer: async () => {
      throw originFailure;
    },
  },
  { name: 'returns a host name', answer: () => 'example.com' },
  { name: 'returns a URL with a path', answer: () => 'https://example.com/path' },
  { name: 'returns an empty string', answer: () => '' },
  { name: 'returns an empty list', answer: () => [] },
  { name: 'returns undefined', answer: () => undefined as unknown as string },
];

const brokenCases = endpoints.flatMap(({ endpoint }) =>
  brokenOrigins.map((broken) => ({ endpoint, ...broken })),
);

test.each(brokenCases)(
  'finishing $endpoint when expectedOrigin $name is a server fault that keeps the challenge',
  async ({ endpoint, name, answer }) => {
    const passesOnTheFailure = name === 'throws' || name === 'rejects';
    let broken = false;
    const client = createRouteClient({
      expectedOrigin: (request) => (broken ? answer(request) : origin),
    });
    const prepared = await client.prepare(endpoint);
    broken = true;

    const reply = await readReply(await client.finish(prepared));

    expect(reply).toEqual(libraryReply(500, { error: 'Internal server error' }));
    expect(client.reports).toHaveLength(1);
    expect(client.reports[0]?.error).toBeInstanceOf(Error);
    expect(client.reports[0]?.error).not.toHaveProperty('_tag');
    expect(client.reports[0]?.error === originFailure).toBe(passesOnTheFailure);
    broken = false;
    expect((await client.finish(prepared)).status).toBe(prepared.successStatus);
  },
);
