import { createPasskeyClient, PasskeyFailure, toPasskeyFailure } from '@ionaru/passkeys/client';
import type { PasskeyClient } from '@ionaru/passkeys/client';
import {
  createMemoryChallengeStore,
  createPasskeyRoutes,
  PasskeyAlreadyRegistered,
} from '@ionaru/passkeys/server';
import type {} from '@vitest/browser-playwright';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cdp, commands, server } from 'vitest/browser';

import { createMemoryPasskeyStore } from './server/test-support/memory-passkey-store.ts';

declare module 'vitest/browser' {
  interface BrowserCommands {
    /** Defined in `vitest.config.ts`. */
    plugInPlaywrightAuthenticator: () => Promise<void>;
  }
}

interface Host {
  readonly client: PasskeyClient;
  readonly store: ReturnType<typeof createMemoryPasskeyStore>;
  /** The signed-in user, as a session cookie would keep it. */
  readonly session: { userId: string | null };
  readonly faults: unknown[];
}

/** The real routes behind `fetch`, so that only the network is missing. */
function createHost(): Host {
  const store = createMemoryPasskeyStore();
  const session: Host['session'] = { userId: null };
  const faults: unknown[] = [];
  const routes = createPasskeyRoutes<null>({
    rpId: location.hostname,
    rpName: 'End-to-end test',
    expectedOrigin: location.origin,
    store,
    challenges: createMemoryChallengeStore(),
    getSessionUserId: () => session.userId,
    onRegistered: ({ pendingUserId: userId, username, ...credential }) => {
      if (store.createPasskey({ userId, ...credential }) === 'duplicate') {
        throw new PasskeyAlreadyRegistered();
      }
      store.usernames.set(userId, username);
      session.userId = userId;
      return Response.json({ userId }, { status: 201 });
    },
    onAuthenticated: (userId, _context, { userVerified }) => {
      session.userId = userId;
      return Response.json({ user: { userId, userVerified } });
    },
    onError: (error) => {
      faults.push(error);
    },
  });
  // The server library looks for this global, which servers have and a browser page without isolation headers has not.
  vi.stubGlobal('SharedArrayBuffer', class {});
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const request = new Request(new URL(input, location.origin), init);
    if (request.body === undefined) {
      // Firefox has no `Request.body`. Every server runtime has it.
      Object.defineProperty(request, 'body', { value: new Response(init?.body).body });
    }
    const { pathname } = new URL(request.url);
    const route = routes.find(({ method, path }) => method === request.method && path === pathname);
    return route ? await route.handle(request, null) : new Response(null, { status: 404 });
  });
  return { client: createPasskeyClient(), store, session, faults };
}

interface Authenticator {
  readonly name: string;
  /** Connects a new authenticator that holds no passkeys. */
  readonly plugIn: () => Promise<void>;
  readonly unplug: () => Promise<void>;
}

/** Works in every browser, but replaces the browser's WebAuthn code with a script that applies few of its rules. */
const playwrightAuthenticator: Authenticator = {
  name: 'the authenticator of Playwright',
  plugIn: () => commands.plugInPlaywrightAuthenticator(),
  unplug: () => Promise.resolve(),
};

let chromiumAuthenticatorId = '';

/** Runs the browser's own WebAuthn code. Only Chromium has one, through its DevTools protocol. */
const chromiumAuthenticator: Authenticator = {
  name: 'the authenticator of Chromium',
  plugIn: async () => {
    // Playwright's script hides the browser's own methods behind these and has no way to remove them.
    Reflect.deleteProperty(navigator.credentials, 'create');
    Reflect.deleteProperty(navigator.credentials, 'get');
    await cdp().send('WebAuthn.enable');
    const { authenticatorId } = await cdp().send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    chromiumAuthenticatorId = authenticatorId;
  },
  unplug: async () => {
    await cdp().send('WebAuthn.removeVirtualAuthenticator', {
      authenticatorId: chromiumAuthenticatorId,
    });
    await cdp().send('WebAuthn.disable');
  },
};

const isChromium = server.browser === 'chromium';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(
  isChromium ? [playwrightAuthenticator, chromiumAuthenticator] : [playwrightAuthenticator],
)('with $name', ({ plugIn, unplug }) => {
  beforeEach(plugIn);
  afterEach(unplug);

  test('a visitor registers, signs in twice and adds a passkey on another device', async () => {
    const { client, store, session, faults } = createHost();

    const { userId } = await client.register('ada');
    expect(session.userId).toBe(userId);
    expect(store.usernames.get(userId)).toBe('ada');
    const [credentialId = ''] = store.passkeys.keys();
    expect(store.passkeys.get(credentialId)).toMatchObject({ userId, transports: ['internal'] });

    session.userId = null;
    const signedIn = { user: { userId, userVerified: true } };
    expect(await client.login()).toEqual(signedIn);
    const counter = store.passkeys.get(credentialId)?.counter ?? Infinity;
    expect(await client.login()).toEqual(signedIn);
    expect(store.passkeys.get(credentialId)?.counter).toBeGreaterThan(counter);

    await unplug();
    await plugIn();
    const added = await client.addPasskey();
    expect(added.credentialId).not.toBe(credentialId);
    expect(store.passkeys.get(added.credentialId)).toMatchObject({ userId });

    session.userId = null;
    expect(await client.login()).toEqual(signedIn);
    expect(faults).toEqual([]);
  });

  test('a device that already has a passkey of the user refuses another one', async () => {
    const { client, store } = createHost();
    await client.register('ada');

    const failure = await client.addPasskey().then(() => null, toPasskeyFailure);

    expect(failure).toBe(PasskeyFailure.AlreadyRegistered);
    expect(store.passkeys.size).toBe(1);
  });

  test('a passkey that the site removed is refused', async () => {
    const { client, store, session } = createHost();
    await client.register('ada');
    session.userId = null;
    const passkeys = [...store.passkeys.values()];
    store.passkeys.clear();
    for (const passkey of passkeys) {
      store.passkeys.set('other', { ...passkey, credentialId: 'other' });
    }

    await expect(client.login()).rejects.toMatchObject({
      status: 404,
      _tag: 'PasskeyUnknownCredential',
    });
    expect(session.userId).toBeNull();
  });
});

// Playwright's authenticator always verifies the user.
describe.runIf(isChromium)('with an authenticator that cannot verify the user', () => {
  beforeEach(chromiumAuthenticator.plugIn);
  afterEach(chromiumAuthenticator.unplug);

  test('a sign-in without user verification gets no response from the browser', async () => {
    const { client, session } = createHost();
    await client.register('ada');
    session.userId = null;
    await cdp().send('WebAuthn.setUserVerified', {
      authenticatorId: chromiumAuthenticatorId,
      isUserVerified: false,
    });

    const failure = await client.login().then(() => null, toPasskeyFailure);

    expect(failure).toBe(PasskeyFailure.Cancelled);
    expect(session.userId).toBeNull();
  });
});
