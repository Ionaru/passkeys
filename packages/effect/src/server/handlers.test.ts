import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { assert, afterEach, describe, expect, it, vi } from 'vitest';

import { PasskeyAlreadyRegistered } from '../api/errors.ts';
import { SampleGone, SampleSession } from '../test-support/sample-api.ts';
import {
  accountCookie,
  addPasskey,
  registerAccount,
  requestOptions,
  type WebApp,
  withWebApp,
} from '../test-support/web-app.ts';

// The older credential ID sorts after the newer one, so that ordering by ID alone is noticed.
const olderCredentialId = 'zzzzzzzzzzzzzzzzzzzzzw';
const newerCredentialId = 'AAAAAAAAAAAAAAAAAAAAAA';

/** A passkey of a second user, put straight into the store. */
function seedSecondUser(app: WebApp, credentialId = 'bob-credential'): void {
  app.store.usernames.set('user-2', 'bob');
  app.store.passkeys.set(credentialId, {
    userId: 'user-2',
    credentialId,
    publicKey: 'cHVibGljLWtleQ',
    counter: 0,
    transports: [],
    backedUp: false,
    name: 'Bob phone',
    createdAt: 1,
    lastUsedAt: null,
  });
}

/** A registration response that is well formed, for a request that must be refused before it is looked at. */
async function unusedRegistrationResponse(app: WebApp) {
  const creationOptions = { challenge: 'AAAA', user: { id: 'dXNlci0x' } };
  const { response } = await app.authenticator.register(creationOptions);
  return response;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the journey of an account', () => {
  it('registers, signs in, adds a passkey, lists oldest first, removes one and keeps the last', async () => {
    const start = Date.UTC(2026, 0, 1);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);

    await withWebApp({}, async (app) => {
      const first = await registerAccount(app, { credentialId: olderCredentialId });

      vi.setSystemTime(start + 1000);
      const issued = await requestOptions(app, '/v1/auth/authenticate/options');
      const signedIn = await app.send('POST', '/v1/auth/authenticate', {
        payload: {
          challengeId: issued.challengeId,
          response: await app.authenticator.authenticate(issued.options, first),
        },
      });
      expect(signedIn.status).toBe(200);
      expect(signedIn.body).toEqual({ userId: 'user-1' });

      vi.setSystemTime(start + 2000);
      const added = await addPasskey(app, { credentialId: newerCredentialId });
      expect(added.reply.status).toBe(201);
      const second = {
        credentialId: newerCredentialId,
        name: 'Laptop',
        createdAt: start + 2000,
        lastUsedAt: null,
        backedUp: false,
      };
      expect(added.reply.body).toEqual(second);

      // Move the older passkey behind the newer one in the store, so that the store's own order is not the answer.
      const older = app.store.passkeys.get(first.id);
      if (older === undefined) {
        throw new Error('The first passkey is not stored');
      }
      app.store.passkeys.delete(first.id);
      app.store.passkeys.set(first.id, older);

      const listed = await app.send('GET', '/v1/auth/passkeys', { cookie: accountCookie });
      expect(listed.status).toBe(200);
      expect(listed.body).toEqual([
        {
          credentialId: olderCredentialId,
          name: 'Passkey',
          createdAt: start,
          lastUsedAt: start + 1000,
          backedUp: false,
        },
        second,
      ]);

      const removed = await app.send('DELETE', `/v1/auth/passkeys/${first.id}`, {
        cookie: accountCookie,
      });
      expect(removed.status).toBe(204);
      expect(removed.body).toBe('');
      expect([...app.store.passkeys.keys()]).toEqual([newerCredentialId]);
      expect(app.hookCalls.filter((call) => call.hook === 'onRemoved')).toEqual([
        { hook: 'onRemoved', values: [{ userId: 'user-1', credentialId: olderCredentialId }] },
      ]);

      const last = await app.send('DELETE', `/v1/auth/passkeys/${newerCredentialId}`, {
        cookie: accountCookie,
      });
      expect(last.status).toBe(409);
      expect(last.body).toEqual({ _tag: 'PasskeyLastCredential' });
      expect([...app.store.passkeys.keys()]).toEqual([newerCredentialId]);
    });
  });

  it('gives onRegisterBegin the decoded host fields', async () => {
    await withWebApp({}, async (app) => {
      const reply = await app.send('POST', '/v1/auth/register/options', {
        payload: { username: 'ada', unknownField: 'dropped' },
      });

      expect(reply.status).toBe(200);
      expect(app.hookCalls).toStrictEqual([
        { hook: 'onRegisterBegin', values: [{ username: 'ada' }] },
      ]);
    });
  });

  it('gives onRegistered the registration, and the decoded host and library fields', async () => {
    await withWebApp({}, async (app) => {
      const issued = await requestOptions(app, '/v1/auth/register/options');
      const { response, credential } = await app.authenticator.register(issued.options);

      const reply = await app.send('POST', '/v1/auth/register', {
        payload: {
          newsletter: false,
          challengeId: issued.challengeId,
          response: { ...response, clientExtensionResults: {} },
          unknownField: 'dropped',
        },
      });

      expect(reply.status).toBe(200);
      expect(reply.body).toEqual({ userId: 'user-1' });
      const registered = app.hookCalls.filter((call) => call.hook === 'onRegistered');
      expect(registered).toHaveLength(1);
      expect(registered[0]?.values[0]).toMatchObject({
        userId: 'user-1',
        username: 'ada',
        passkey: { userId: 'user-1', credentialId: credential.id, userVerified: true },
      });
      expect(registered[0]?.values[1]).toEqual({
        newsletter: false,
        challengeId: issued.challengeId,
        response,
      });
    });
  });
});

describe('a failure of the library', () => {
  it('answers a replayed sign-in with 400 and only the tag', async () => {
    await withWebApp({}, async (app) => {
      const credential = await registerAccount(app);
      const issued = await requestOptions(app, '/v1/auth/authenticate/options');
      const payload = {
        challengeId: issued.challengeId,
        response: await app.authenticator.authenticate(issued.options, credential),
      };

      const first = await app.send('POST', '/v1/auth/authenticate', { payload });
      const replayed = await app.send('POST', '/v1/auth/authenticate', { payload });

      expect(first.status).toBe(200);
      expect(replayed.status).toBe(400);
      expect(replayed.body).toEqual({ _tag: 'PasskeyChallengeInvalid' });
      expect(app.hookCalls.filter((call) => call.hook === 'onAuthenticated')).toHaveLength(1);
    });
  });

  it('answers an unknown credential with 404 and only the tag', async () => {
    await withWebApp({}, async (app) => {
      const credential = await registerAccount(app);
      const issued = await requestOptions(app, '/v1/auth/authenticate/options');
      const response = await app.authenticator.authenticate(issued.options, credential);

      const reply = await app.send('POST', '/v1/auth/authenticate', {
        payload: {
          challengeId: issued.challengeId,
          response: { ...response, id: newerCredentialId, rawId: newerCredentialId },
        },
      });

      expect(reply.status).toBe(404);
      expect(reply.body).toEqual({ _tag: 'PasskeyUnknownCredential' });
    });
  });

  it('answers a failed verification with 401 and only the tag', async () => {
    await withWebApp({}, async (app) => {
      const credential = await registerAccount(app);
      const issued = await requestOptions(app, '/v1/auth/authenticate/options');

      const reply = await app.send('POST', '/v1/auth/authenticate', {
        payload: {
          challengeId: issued.challengeId,
          response: await app.authenticator.authenticate(issued.options, credential, {
            origin: 'https://attacker.example',
          }),
        },
      });

      expect(reply.status).toBe(401);
      expect(reply.body).toEqual({ _tag: 'PasskeyVerificationFailed' });
      expect(app.hookCalls.filter((call) => call.hook === 'onAuthenticated')).toEqual([]);
    });
  });

  it('answers the registration of a stored credential ID with 409 and only the tag', async () => {
    await withWebApp({}, async (app) => {
      seedSecondUser(app, newerCredentialId);
      const issued = await requestOptions(app, '/v1/auth/register/options');
      const { response } = await app.authenticator.register(issued.options, {
        credentialId: newerCredentialId,
      });

      const reply = await app.send('POST', '/v1/auth/register', {
        payload: { newsletter: true, challengeId: issued.challengeId, response },
      });

      expect(reply.status).toBe(409);
      expect(reply.body).toEqual({ _tag: 'PasskeyAlreadyRegistered' });
      expect(app.hookCalls.filter((call) => call.hook === 'onRegistered')).toEqual([]);
      expect(app.store.passkeys.get(newerCredentialId)?.userId).toBe('user-2');
    });
  });

  it('answers the addition of a stored credential ID with 409 and only the tag', async () => {
    await withWebApp({}, async (app) => {
      const first = await registerAccount(app);
      const stored = app.store.passkeys.get(first.id);

      const { reply } = await addPasskey(app, { credentialId: first.id });

      expect(reply.status).toBe(409);
      expect(reply.body).toEqual({ _tag: 'PasskeyAlreadyRegistered' });
      expect([...app.store.passkeys.values()]).toEqual([stored]);
    });
  });
});

describe('a failure of a hook', () => {
  it('answers a host error of onRegisterBegin with its status and tag', async () => {
    await withWebApp({ onRegisterBegin: Effect.fail(new SampleGone({})) }, async (app) => {
      const reply = await app.send('POST', '/v1/auth/register/options', {
        payload: { username: 'ada' },
      });

      expect(reply.status).toBe(410);
      expect(reply.body).toEqual({ _tag: 'SampleGone' });
    });
  });

  it('answers PasskeyAlreadyRegistered of onRegistered with 409', async () => {
    await withWebApp(
      { onRegistered: Effect.fail(new PasskeyAlreadyRegistered({})) },
      async (app) => {
        const issued = await requestOptions(app, '/v1/auth/register/options');
        const { response } = await app.authenticator.register(issued.options);

        const reply = await app.send('POST', '/v1/auth/register', {
          payload: { newsletter: true, challengeId: issued.challengeId, response },
        });

        expect(reply.status).toBe(409);
        expect(reply.body).toEqual({ _tag: 'PasskeyAlreadyRegistered' });
      },
    );
  });
});

describe('a cookie set by a hook', () => {
  const setSessionCookie = (value: string) =>
    HttpApiBuilder.securitySetCookie(SampleSession.security.session, value);

  it('is on the response of register', async () => {
    await withWebApp({ onRegistered: setSessionCookie('after-registration') }, async (app) => {
      const issued = await requestOptions(app, '/v1/auth/register/options');
      const { response } = await app.authenticator.register(issued.options);

      const reply = await app.send('POST', '/v1/auth/register', {
        payload: { newsletter: true, challengeId: issued.challengeId, response },
      });

      expect(reply.status).toBe(200);
      expect(reply.headers.getSetCookie()).toEqual([
        expect.stringMatching(/^session=after-registration(;|$)/),
      ]);
    });
  });

  it('is on the response of authenticate', async () => {
    await withWebApp({ onAuthenticated: setSessionCookie('after-sign-in') }, async (app) => {
      const credential = await registerAccount(app);
      const issued = await requestOptions(app, '/v1/auth/authenticate/options');

      const reply = await app.send('POST', '/v1/auth/authenticate', {
        payload: {
          challengeId: issued.challengeId,
          response: await app.authenticator.authenticate(issued.options, credential),
        },
      });

      expect(reply.status).toBe(200);
      expect(reply.headers.getSetCookie()).toEqual([
        expect.stringMatching(/^session=after-sign-in(;|$)/),
      ]);
    });
  });
});

describe('a request the endpoint cannot decode', () => {
  it('gives 400 for register options without the host field, and runs no hook', async () => {
    await withWebApp({}, async (app) => {
      const reply = await app.send('POST', '/v1/auth/register/options', { payload: {} });

      expect(reply.status).toBe(400);
      expect(app.hookCalls).toEqual([]);
      expect(app.store.calls).toEqual([]);
    });
  });

  it('gives 400 for a registration without the host field, and runs no hook', async () => {
    await withWebApp({}, async (app) => {
      const issued = await requestOptions(app, '/v1/auth/register/options');
      const { response } = await app.authenticator.register(issued.options);
      const hookCallsBefore = [...app.hookCalls];

      const reply = await app.send('POST', '/v1/auth/register', {
        payload: { challengeId: issued.challengeId, response },
      });

      expect(reply.status).toBe(400);
      expect(app.hookCalls).toEqual(hookCallsBefore);
      expect(app.store.calls).toEqual([]);
      expect(app.store.passkeys.size).toBe(0);
    });
  });

  it.each([
    '/v1/auth/register/options',
    '/v1/auth/register',
    '/v1/auth/authenticate',
    '/v1/auth/passkeys',
  ])('gives 400 for a body that is no JSON on POST %s, and runs no hook', async (path) => {
    await withWebApp({}, async (app) => {
      const reply = await app.send('POST', path, {
        cookie: accountCookie,
        contentType: 'application/json',
        body: '{"username": ',
      });

      expect(reply.status).toBe(400);
      expect(app.hookCalls).toEqual([]);
      expect(app.store.calls).toEqual([]);
    });
  });
});

describe('a session endpoint without a session cookie', () => {
  it.each([
    ['POST', '/v1/auth/passkeys/options'],
    ['POST', '/v1/auth/passkeys'],
    ['GET', '/v1/auth/passkeys'],
    ['DELETE', '/v1/auth/passkeys/bob-credential'],
  ])('%s %s answers 401 and reaches no store method', async (method, path) => {
    await withWebApp({}, async (app) => {
      seedSecondUser(app);
      const response = await unusedRegistrationResponse(app);

      const reply = await app.send(
        method,
        path,
        method === 'POST' && path === '/v1/auth/passkeys'
          ? { payload: { challengeId: crypto.randomUUID(), response } }
          : {},
      );

      expect(reply.status).toBe(401);
      expect(reply.body).toEqual({ _tag: 'Unauthorized' });
      expect(app.store.calls).toEqual([]);
      expect(app.hookCalls).toEqual([]);
      expect([...app.store.passkeys.keys()]).toEqual(['bob-credential']);
    });
  });
});

describe('a session that recheckSession refuses', () => {
  const answerOf = (reply: Awaited<ReturnType<WebApp['send']>>) => ({
    status: reply.status,
    headers: Object.fromEntries(reply.headers),
    body: reply.body,
  });

  it('answers add as the middleware does and stores nothing', async () => {
    await withWebApp({}, async (app) => {
      const first = await registerAccount(app);
      app.revokedUserIds.add('user-1');

      const { reply } = await addPasskey(app);
      const withoutSession = await app.send('POST', '/v1/auth/passkeys', {
        payload: {
          challengeId: crypto.randomUUID(),
          response: await unusedRegistrationResponse(app),
        },
      });

      expect(reply.status).toBe(401);
      expect(answerOf(reply)).toEqual(answerOf(withoutSession));
      expect([...app.store.passkeys.keys()]).toEqual([first.id]);
      expect(app.store.calls.filter((call) => call.method === 'createPasskey')).toEqual([]);
      expect(app.hookCalls.filter((call) => call.hook === 'recheckSession')).toHaveLength(1);
    });
  });

  it('answers remove as the middleware does and removes nothing', async () => {
    await withWebApp({}, async (app) => {
      const first = await registerAccount(app);
      const { credential: second } = await addPasskey(app);
      app.revokedUserIds.add('user-1');

      const reply = await app.send('DELETE', `/v1/auth/passkeys/${first.id}`, {
        cookie: accountCookie,
      });
      const withoutSession = await app.send('DELETE', `/v1/auth/passkeys/${first.id}`);

      expect(reply.status).toBe(401);
      expect(answerOf(reply)).toEqual(answerOf(withoutSession));
      expect([...app.store.passkeys.keys()]).toEqual([first.id, second.id]);
      expect(app.store.calls.filter((call) => call.method === 'deletePasskey')).toEqual([]);
      expect(app.hookCalls.filter((call) => call.hook === 'onRemoved')).toEqual([]);
    });
  });
});

describe('a second user', () => {
  it('lists only their own passkeys', async () => {
    await withWebApp({}, async (app) => {
      await registerAccount(app);
      seedSecondUser(app);

      const listed = await app.send('GET', '/v1/auth/passkeys', { cookie: 'session=user-2' });

      expect(listed.status).toBe(200);
      expect(listed.body).toEqual([
        {
          credentialId: 'bob-credential',
          name: 'Bob phone',
          createdAt: 1,
          lastUsedAt: null,
          backedUp: false,
        },
      ]);
    });
  });

  it.each(['', ' ', 'x'.repeat(101)])(
    'can list and remove a passkey that the host stored under the name %j',
    async (name) => {
      await withWebApp({}, async (app) => {
        seedSecondUser(app);
        const passkey = app.store.passkeys.get('bob-credential');
        assert.ok(passkey);
        app.store.passkeys.set('bob-credential', { ...passkey, name });
        app.store.passkeys.set('bob-spare', {
          ...passkey,
          credentialId: 'bob-spare',
          createdAt: 2,
        });

        const listed = await app.send('GET', '/v1/auth/passkeys', { cookie: 'session=user-2' });
        const removed = await app.send('DELETE', '/v1/auth/passkeys/bob-credential', {
          cookie: 'session=user-2',
        });

        expect(listed.status).toBe(200);
        expect(listed.body).toMatchObject([{ name }, { name: 'Bob phone' }]);
        expect(removed.status).toBe(204);
      });
    },
  );

  it('gets the list with a header that forbids every cache to keep it', async () => {
    await withWebApp({}, async (app) => {
      seedSecondUser(app);

      const listed = await app.send('GET', '/v1/auth/passkeys', { cookie: 'session=user-2' });

      expect(listed.headers.get('cache-control')).toBe('no-store');
    });
  });

  it('gets 404 for removing the passkey of someone else, which stays', async () => {
    await withWebApp({}, async (app) => {
      const first = await registerAccount(app);
      seedSecondUser(app);

      const reply = await app.send('DELETE', `/v1/auth/passkeys/${first.id}`, {
        cookie: 'session=user-2',
      });

      expect(reply.status).toBe(404);
      expect(reply.body).toEqual({ _tag: 'PasskeyUnknownCredential' });
      expect(app.store.passkeys.has(first.id)).toBe(true);
      expect(app.hookCalls.filter((call) => call.hook === 'onRemoved')).toEqual([]);
    });
  });
});
