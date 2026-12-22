import type { RequestEventCommon } from '@qwik.dev/router/middleware/request-handler';

import {
  createMemoryChallengeStore,
  passkeyAuth,
  PasskeyAlreadyRegistered,
} from '@ionaru/qwik-passkeys/server';
import type { ChallengeStore, PasskeyConfig, PasskeyStore } from '@ionaru/qwik-passkeys/server';
import type { AuthenticationOptions, RegistrationOptions } from '@ionaru/passkeys/api';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';
import type { SoftCredential } from '@ionaru/passkeys/testing';

import { createMemoryPasskeyStore } from '../../../core/src/server/test-support/memory-passkey-store.ts';

import { serverPlugins } from './router-config.ts';
import { send } from './send.ts';
import type { SendSettings } from './send.ts';

export const origin: string = 'https://example.com';
export const rpId: string = 'example.com';
export const registerPath: string = '/api/auth/register';
export const addPasskeyPath: string = '/api/auth/add-passkey';
export const authenticatePath: string = '/api/auth/authenticate';

/** The request header that stands in for a session cookie. */
export const sessionHeader: string = 'x-session-user';

/** What `fetch` sends. Without it Qwik answers its own errors with a rendered page. */
const fetchAccept = '*/*';

/** Where the earlier plugin puts the signed-in user in `event.sharedMap`. */
export const sessionKey: string = 'sessionUserId';

/** The places where a host's code runs, so that a test can make any of them throw. */
export type FaultPoint =
  | 'getSessionUserId'
  | 'validateUsername'
  | 'onRegistered'
  | 'onAuthenticated'
  | 'findPasskey'
  | 'hasAnyPasskeys'
  | 'saveChallenge';

/** Gets the event of the request at hand and returns what the host's code throws there. */
export type Fault = (event: RequestEventCommon) => unknown;

export function getRequest(path: string, sessionUserId?: string): Request {
  return new Request(`${origin}${path}`, {
    headers: {
      accept: fetchAccept,
      ...(sessionUserId === undefined ? {} : { [sessionHeader]: sessionUserId }),
    },
  });
}

/** The headers of a POST that a browser on the site makes. */
export function postHeaders(sessionUserId?: string): Record<string, string> {
  return {
    accept: fetchAccept,
    origin,
    'content-type': 'application/json',
    ...(sessionUserId === undefined ? {} : { [sessionHeader]: sessionUserId }),
  };
}

export function postRequest(path: string, body: unknown, sessionUserId?: string): Request {
  return new Request(`${origin}${path}`, {
    method: 'POST',
    headers: postHeaders(sessionUserId),
    body: JSON.stringify(body),
  });
}

export interface Prepared {
  /** The request that finishes the ceremony, ready to be sent. */
  readonly request: Request;
  readonly credential: SoftCredential;
}

export interface PasskeyHost {
  readonly memory: ReturnType<typeof createMemoryPasskeyStore>;
  readonly faults: Map<FaultPoint, Fault>;
  /** What `onError` got, in order. */
  readonly reports: unknown[];
  /** The requests that reached the plugin after `passkeyAuth`, in order. */
  readonly passedOn: Request[];
  /** The event of the last request that reached the app, as the earlier plugin got it. */
  readonly currentEvent: () => RequestEventCommon | undefined;
  /** The IDs of the challenges that were saved and taken. */
  readonly savedChallenges: string[];
  readonly takenChallenges: string[];
  readonly send: (request: Request, settings?: SendSettings) => Promise<Response>;
  readonly prepareRegistration: (username?: string) => Promise<Prepared>;
  readonly prepareAuthentication: (credential: SoftCredential) => Promise<Prepared>;
  readonly prepareAddPasskey: (userId: string) => Promise<Prepared>;
  /** Registers a passkey through the app. */
  readonly register: (username?: string) => Promise<SoftCredential>;
  /** Puts a passkey in the store without a ceremony, so that a sign-in can begin. */
  readonly storePasskey: (userId: string) => void;
}

export interface EarlierPlugin {
  /** The `Cache-Control` that a plugin before `passkeyAuth` sets on every request. */
  readonly cacheControl?: string;
}

/**
 * An app with three server plugins, over stores in memory: a session plugin, `passkeyAuth`, and one that records what
 * reaches it. It replaces the plugins of the app that was there before.
 */
export function createPasskeyHost(
  settings: Partial<PasskeyConfig> = {},
  earlier: EarlierPlugin = {},
): PasskeyHost {
  const faults = new Map<FaultPoint, Fault>();
  let currentEvent: RequestEventCommon | undefined;
  const interrupt = (point: FaultPoint, event = currentEvent): void => {
    const fault = faults.get(point);
    if (fault === undefined) {
      return;
    }
    if (event === undefined) {
      throw new Error(`No request reached the app before ${point}.`);
    }
    throw fault(event);
  };

  const memory = createMemoryPasskeyStore();
  const store: PasskeyStore = {
    ...memory,
    findPasskey: (credentialId) => {
      interrupt('findPasskey');
      return memory.findPasskey(credentialId);
    },
    hasAnyPasskeys: () => {
      interrupt('hasAnyPasskeys');
      return memory.hasAnyPasskeys();
    },
  };

  const savedChallenges: string[] = [];
  const takenChallenges: string[] = [];
  const memoryChallenges = createMemoryChallengeStore();
  const challenges: ChallengeStore = {
    saveChallenge: (challengeId, entry) => {
      interrupt('saveChallenge');
      savedChallenges.push(challengeId);
      return memoryChallenges.saveChallenge(challengeId, entry);
    },
    takeChallenge: (challengeId) => {
      takenChallenges.push(challengeId);
      return memoryChallenges.takeChallenge(challengeId);
    },
  };

  const reports: unknown[] = [];
  const config: PasskeyConfig = {
    rpId,
    rpName: 'Example',
    expectedOrigin: origin,
    store,
    challenges,
    validateUsername: (_username, event) => {
      interrupt('validateUsername', event);
      return null;
    },
    getSessionUserId: (event) => {
      interrupt('getSessionUserId', event);
      return (event.sharedMap.get(sessionKey) as string | null | undefined) ?? null;
    },
    onRegistered: ({ pendingUserId, username, ...credential }, event) => {
      interrupt('onRegistered', event);
      if (memory.createPasskey({ ...credential, userId: pendingUserId }) === 'duplicate') {
        throw new PasskeyAlreadyRegistered();
      }
      memory.usernames.set(pendingUserId, username);
      return Response.json({ userId: pendingUserId }, { status: 201 });
    },
    onAuthenticated: (userId, event) => {
      interrupt('onAuthenticated', event);
      return Response.json({ user: { userId } });
    },
    onError: (error) => {
      reports.push(error);
    },
    ...settings,
  };

  const passedOn: Request[] = [];
  serverPlugins.length = 0;
  serverPlugins.push(
    {
      onRequest: (event) => {
        currentEvent = event;
        event.sharedMap.set(sessionKey, event.request.headers.get(sessionHeader));
        if (earlier.cacheControl !== undefined) {
          event.headers.set('cache-control', earlier.cacheControl);
        }
      },
    },
    { onRequest: passkeyAuth(config) },
    {
      onRequest: (event) => {
        passedOn.push(event.request);
        // Ends the chain without an answer, before the router would render a page.
        throw event.exit();
      },
    },
  );

  const basePath = settings.basePath ?? '/api/auth';
  const authenticator = createSoftAuthenticator({ origin, rpId });

  const begin = async <Options>(
    path: string,
    sessionUserId?: string,
  ): Promise<{ challengeId: string; options: Options }> => {
    const response = await send(getRequest(path, sessionUserId));
    if (response.status !== 200) {
      throw new Error(`GET ${path} answered ${response.status}: ${await response.text()}`);
    }
    return (await response.json()) as { challengeId: string; options: Options };
  };

  const prepareRegistration = async (username = 'ada'): Promise<Prepared> => {
    const { challengeId, options } = await begin<RegistrationOptions>(
      `${basePath}/register?${new URLSearchParams({ username }).toString()}`,
    );
    const { response, credential } = await authenticator.register(options);
    return {
      request: postRequest(`${basePath}/register`, {
        challengeId,
        username,
        credential: response,
      }),
      credential,
    };
  };

  const prepareAuthentication = async (credential: SoftCredential): Promise<Prepared> => {
    const { challengeId, options } = await begin<AuthenticationOptions>(`${basePath}/authenticate`);
    const response = await authenticator.authenticate(options, credential);
    return {
      request: postRequest(`${basePath}/authenticate`, { challengeId, credential: response }),
      credential,
    };
  };

  const prepareAddPasskey = async (userId: string): Promise<Prepared> => {
    const { challengeId, options } = await begin<RegistrationOptions>(
      `${basePath}/add-passkey`,
      userId,
    );
    const { response, credential } = await authenticator.register(options);
    return {
      request: postRequest(
        `${basePath}/add-passkey`,
        { challengeId, credential: response },
        userId,
      ),
      credential,
    };
  };

  const register = async (username = 'ada'): Promise<SoftCredential> => {
    const { request, credential } = await prepareRegistration(username);
    const response = await send(request);
    if (response.status !== 201) {
      throw new Error(`Registration answered ${response.status}: ${await response.text()}`);
    }
    return credential;
  };

  const storePasskey = (userId: string): void => {
    memory.usernames.set(userId, 'ada');
    memory.createPasskey({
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

  return {
    memory,
    faults,
    reports,
    passedOn,
    currentEvent: () => currentEvent,
    savedChallenges,
    takenChallenges,
    send,
    prepareRegistration,
    prepareAuthentication,
    prepareAddPasskey,
    register,
    storePasskey,
  };
}
