import {
  createMemoryChallengeStore,
  createPasskeyRoutes,
  PasskeyAlreadyRegistered,
} from '@ionaru/passkeys/server';
import type {
  ChallengeEntry,
  ChallengeStore,
  PasskeyRoute,
  PasskeyRoutesOptions,
  PasskeyStore,
} from '@ionaru/passkeys/server';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';
import type {
  SoftAuthenticateOverrides,
  SoftCredential,
  SoftRegisterOverrides,
} from '@ionaru/passkeys/testing';
import type { AuthenticationOptions, RegistrationOptions } from '@ionaru/passkeys/api';

import { createMemoryPasskeyStore } from './memory-passkey-store.ts';

export const origin: string = 'https://example.com';
export const rpId: string = 'example.com';
export const registerPath: string = '/api/auth/register';
export const addPasskeyPath: string = '/api/auth/add-passkey';
export const authenticatePath: string = '/api/auth/authenticate';
export const sessionUser: string = 'user-1';

export interface HostContext {
  readonly sessionUserId: string | null;
}

/** The places where a host's code runs, so that a test can make any of them throw. */
export type FaultPoint =
  | 'findPasskey'
  | 'listPasskeys'
  | 'createPasskey'
  | 'updateCounter'
  | 'findUsername'
  | 'hasAnyPasskeys'
  | 'saveChallenge'
  | 'takeChallenge'
  | 'validateUsername'
  | 'getSessionUserId'
  | 'onRegistered'
  | 'onAuthenticated';

export type FinishEndpoint = 'register' | 'add-passkey' | 'authenticate';

export interface PreparedFinish {
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly sessionUserId: string | null;
  readonly successStatus: number;
}

export interface Report {
  readonly error: unknown;
  readonly request: Request;
}

export interface Reply {
  readonly status: number;
  readonly cacheControl: string | null;
  readonly body: unknown;
}

/** The status, cache header and whole parsed body of a response. */
export async function readReply(response: Response): Promise<Reply> {
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // A host hook may answer with plain text; the assertion then shows it as it is.
  }
  return {
    status: response.status,
    cacheControl: response.headers.get('cache-control'),
    body,
  };
}

/** The reply that the library is expected to make itself. */
export function libraryReply(status: number, body: unknown): Reply {
  return { status, cacheControl: 'no-store', body };
}

export function getRequest(path: string): Request {
  return new Request(new URL(path, origin));
}

/** A POST with exactly the given headers. A string body is sent as is, anything else as JSON. */
export function postRequest(
  path: string,
  body: unknown,
  headers: Record<string, string> = { 'content-type': 'application/json' },
): Request {
  return new Request(new URL(path, origin), {
    method: 'POST',
    headers,
    body: new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

/** Bodies that are refused before the ceremony is looked at, with the reply that each one gets. */
export const refusedBodies: {
  readonly name: string;
  readonly status: number;
  readonly request: (path: string) => Request;
}[] = [
  {
    name: 'a wrong media type',
    status: 415,
    request: (path) => postRequest(path, '{}', { 'content-type': 'text/plain' }),
  },
  {
    name: 'a body over the limit',
    status: 413,
    request: (path) => postRequest(path, ' '.repeat(65_537)),
  },
  {
    name: 'a body that is not JSON',
    status: 400,
    request: (path) => postRequest(path, 'not JSON'),
  },
  { name: 'a body of the wrong shape', status: 400, request: (path) => postRequest(path, {}) },
];

export interface RouteClientSettings extends Partial<PasskeyRoutesOptions<HostContext>> {
  /** Leaves `onError` out, so that the library's own reporter runs. */
  readonly useDefaultReporter?: boolean;
}

export type PreparedCeremony = PreparedFinish & { readonly credential: SoftCredential };

export type PreparedRegistration = PreparedCeremony & { readonly options: RegistrationOptions };

export interface RouteClient {
  readonly routes: readonly PasskeyRoute<HostContext>[];
  readonly memory: ReturnType<typeof createMemoryPasskeyStore>;
  readonly faults: Map<FaultPoint, unknown>;
  readonly reports: Report[];
  readonly savedChallenges: { readonly challengeId: string; readonly entry: ChallengeEntry }[];
  readonly authenticator: ReturnType<typeof createSoftAuthenticator>;
  readonly send: (request: Request, sessionUserId?: string | null) => Promise<Response>;
  readonly begin: <Options>(
    path: string,
    sessionUserId?: string | null,
  ) => Promise<{ challengeId: string; options: Options }>;
  readonly beginRegistration: (
    username?: string,
  ) => Promise<{ challengeId: string; options: RegistrationOptions }>;
  readonly prepareRegistration: (
    username?: string,
    changes?: SoftRegisterOverrides,
  ) => Promise<PreparedRegistration>;
  readonly prepareAddPasskey: (changes?: SoftRegisterOverrides) => Promise<PreparedCeremony>;
  readonly prepareAuthentication: (
    changes?: SoftAuthenticateOverrides,
  ) => Promise<PreparedCeremony>;
  readonly prepare: (endpoint: FinishEndpoint) => Promise<PreparedFinish>;
  readonly finish: (prepared: PreparedFinish) => Promise<Response>;
  readonly register: (
    username?: string,
    changes?: SoftRegisterOverrides,
  ) => Promise<SoftCredential>;
}

export function createRouteClient(settings: RouteClientSettings = {}): RouteClient {
  const { useDefaultReporter = false, ...overrides } = settings;
  const faults = new Map<FaultPoint, unknown>();
  const interrupt = (point: FaultPoint): void => {
    if (faults.has(point)) {
      throw faults.get(point);
    }
  };

  const memory = createMemoryPasskeyStore();
  const store: PasskeyStore = {
    findPasskey: (credentialId) => {
      interrupt('findPasskey');
      return memory.findPasskey(credentialId);
    },
    listPasskeys: (userId) => {
      interrupt('listPasskeys');
      return memory.listPasskeys(userId);
    },
    createPasskey: (passkey) => {
      interrupt('createPasskey');
      return memory.createPasskey(passkey);
    },
    updateCounter: (userId, credentialId, expected, next) => {
      interrupt('updateCounter');
      return memory.updateCounter(userId, credentialId, expected, next);
    },
    findUsername: (userId) => {
      interrupt('findUsername');
      return memory.findUsername(userId);
    },
    hasAnyPasskeys: () => {
      interrupt('hasAnyPasskeys');
      return memory.hasAnyPasskeys();
    },
  };

  const memoryChallenges = createMemoryChallengeStore();
  const savedChallenges: { readonly challengeId: string; readonly entry: ChallengeEntry }[] = [];
  const challenges: ChallengeStore = {
    saveChallenge: (challengeId, entry) => {
      interrupt('saveChallenge');
      savedChallenges.push({ challengeId, entry });
      return memoryChallenges.saveChallenge(challengeId, entry);
    },
    takeChallenge: (challengeId) => {
      interrupt('takeChallenge');
      return memoryChallenges.takeChallenge(challengeId);
    },
  };

  const reports: Report[] = [];
  const options: PasskeyRoutesOptions<HostContext> = {
    rpId,
    rpName: 'Example',
    expectedOrigin: origin,
    store,
    challenges,
    validateUsername: () => {
      interrupt('validateUsername');
      return null;
    },
    getSessionUserId: (context) => {
      interrupt('getSessionUserId');
      return context.sessionUserId;
    },
    onRegistered: (verified) => {
      interrupt('onRegistered');
      const { pendingUserId, username, ...credential } = verified;
      if (memory.createPasskey({ ...credential, userId: pendingUserId }) === 'duplicate') {
        throw new PasskeyAlreadyRegistered();
      }
      memory.usernames.set(pendingUserId, username);
      return new Response('registered', { status: 201 });
    },
    onAuthenticated: () => {
      interrupt('onAuthenticated');
      return new Response('authenticated', { status: 200 });
    },
    ...(useDefaultReporter
      ? {}
      : {
          onError: (error: unknown, request: Request): void => {
            reports.push({ error, request });
          },
        }),
    ...overrides,
  };
  const routes: readonly PasskeyRoute<HostContext>[] = createPasskeyRoutes<HostContext>(options);
  const authenticator = createSoftAuthenticator({ origin, rpId });

  const send = (request: Request, sessionUserId: string | null = null): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const route = routes.find(
      (candidate) => candidate.method === request.method && candidate.path === pathname,
    );
    if (route === undefined) {
      throw new Error(`No route for ${request.method} ${pathname}`);
    }
    return route.handle(request, { sessionUserId });
  };

  const begin = async <Options>(
    path: string,
    sessionUserId: string | null = null,
  ): Promise<{ challengeId: string; options: Options }> => {
    const response = await send(getRequest(path), sessionUserId);
    if (response.status !== 200) {
      throw new Error(`GET ${path} answered ${response.status}: ${await response.text()}`);
    }
    return (await response.json()) as { challengeId: string; options: Options };
  };

  const beginRegistration = (username = 'ada') =>
    begin<RegistrationOptions>(`${registerPath}?${new URLSearchParams({ username }).toString()}`);

  const prepareRegistration = async (username = 'ada', changes?: SoftRegisterOverrides) => {
    const { challengeId, options: creationOptions } = await beginRegistration(username);
    const { response, credential } = await authenticator.register(creationOptions, changes);
    return {
      path: registerPath,
      body: { challengeId, username, credential: response },
      sessionUserId: null,
      successStatus: 201,
      credential,
      options: creationOptions,
    };
  };

  const prepareAddPasskey = async (changes?: SoftRegisterOverrides) => {
    memory.usernames.set(sessionUser, 'ada');
    const { challengeId, options: creationOptions } = await begin<RegistrationOptions>(
      addPasskeyPath,
      sessionUser,
    );
    const { response, credential } = await authenticator.register(creationOptions, changes);
    return {
      path: addPasskeyPath,
      body: { challengeId, credential: response },
      sessionUserId: sessionUser,
      successStatus: 201,
      credential,
    };
  };

  const finish = (prepared: PreparedFinish): Promise<Response> =>
    send(postRequest(prepared.path, prepared.body), prepared.sessionUserId);

  /** Registers a passkey through the routes. */
  const register = async (
    username = 'ada',
    changes?: SoftRegisterOverrides,
  ): Promise<SoftCredential> => {
    const prepared = await prepareRegistration(username, changes);
    const response = await finish(prepared);
    if (response.status !== prepared.successStatus) {
      throw new Error(`Registration answered ${response.status}: ${await response.text()}`);
    }
    return prepared.credential;
  };

  /** A sign-in that is ready to be sent, for a passkey that was registered first. */
  const prepareAuthentication = async (changes?: SoftAuthenticateOverrides) => {
    const credential = await register();
    const { challengeId, options: requestOptions } =
      await begin<AuthenticationOptions>(authenticatePath);
    const response = await authenticator.authenticate(requestOptions, credential, changes);
    return {
      path: authenticatePath,
      body: { challengeId, credential: response },
      sessionUserId: null,
      successStatus: 200,
      credential,
    };
  };

  const prepare = (endpoint: FinishEndpoint): Promise<PreparedFinish> => {
    switch (endpoint) {
      case 'register': {
        return prepareRegistration();
      }
      case 'add-passkey': {
        return prepareAddPasskey();
      }
      case 'authenticate': {
        return prepareAuthentication();
      }
    }
  };

  return {
    routes,
    memory,
    faults,
    reports,
    savedChallenges,
    authenticator,
    send,
    begin,
    beginRegistration,
    prepareRegistration,
    prepareAddPasskey,
    prepareAuthentication,
    prepare,
    finish,
    register,
  };
}
