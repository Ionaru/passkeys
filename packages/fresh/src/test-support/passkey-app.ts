import { App } from 'fresh';

import {
  createMemoryChallengeStore,
  passkeyAuth,
  PasskeyAlreadyRegistered,
} from '@ionaru/fresh-passkeys/server';
import type { ChallengeStore, PasskeyConfig, PasskeyStore } from '@ionaru/fresh-passkeys/server';
import type { AuthenticationOptions, RegistrationOptions } from '@ionaru/passkeys/api';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';
import type { SoftCredential } from '@ionaru/passkeys/testing';

import { createMemoryPasskeyStore } from '../../../core/src/server/test-support/memory-passkey-store.ts';

export const origin: string = 'https://example.com';
export const rpId: string = 'example.com';
export const registerPath: string = '/api/auth/register';
export const addPasskeyPath: string = '/api/auth/add-passkey';
export const authenticatePath: string = '/api/auth/authenticate';

/** The request header that stands in for a session cookie. */
const sessionHeader = 'x-session-user';

/** What the middleware of the test app puts in the state. */
export interface AppState {
  sessionUserId: string | null;
}

/** The places where a host's code runs, so that a test can make any of them throw. */
export type FaultPoint =
  | 'getSessionUserId'
  | 'validateUsername'
  | 'onRegistered'
  | 'onAuthenticated'
  | 'findPasskey'
  | 'hasAnyPasskeys'
  | 'saveChallenge';

export interface Report {
  readonly error: unknown;
  readonly request: Request;
}

export function getRequest(path: string, sessionUserId?: string): Request {
  return new Request(new URL(path, origin), {
    headers: sessionUserId === undefined ? {} : { [sessionHeader]: sessionUserId },
  });
}

export function postRequest(path: string, body: unknown, sessionUserId?: string): Request {
  return new Request(new URL(path, origin), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(sessionUserId === undefined ? {} : { [sessionHeader]: sessionUserId }),
    },
    body: JSON.stringify(body),
  });
}

export interface Prepared {
  /** The request that finishes the ceremony, ready to be sent. */
  readonly request: Request;
  readonly credential: SoftCredential;
}

export interface PasskeyApp {
  readonly app: App<AppState>;
  /** What `passkeyAuth` returned. */
  readonly returned: App<AppState>;
  readonly memory: ReturnType<typeof createMemoryPasskeyStore>;
  /** The state object of every request that reached the middleware, in order. */
  readonly states: AppState[];
  readonly faults: Map<FaultPoint, unknown>;
  readonly reports: Report[];
  readonly send: (request: Request) => Promise<Response>;
  readonly prepareRegistration: (username?: string) => Promise<Prepared>;
  readonly prepareAuthentication: (credential: SoftCredential) => Promise<Prepared>;
  readonly prepareAddPasskey: (userId: string) => Promise<Prepared>;
  /** Registers a passkey through the app. */
  readonly register: (username?: string) => Promise<SoftCredential>;
}

export interface OtherRoutes {
  /** Adds routes to the app before `passkeyAuth`. */
  readonly before?: (app: App<AppState>) => void;
  /** Adds routes to the app after `passkeyAuth`. */
  readonly after?: (app: App<AppState>) => void;
}

/** A real Fresh app with a session middleware and `passkeyAuth`, over stores in memory. */
export function createPasskeyApp(
  settings: Partial<PasskeyConfig<AppState>> = {},
  otherRoutes: OtherRoutes = {},
): PasskeyApp {
  const faults = new Map<FaultPoint, unknown>();
  const interrupt = (point: FaultPoint): void => {
    if (faults.has(point)) {
      throw faults.get(point);
    }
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

  const memoryChallenges = createMemoryChallengeStore();
  const challenges: ChallengeStore = {
    saveChallenge: (challengeId, entry) => {
      interrupt('saveChallenge');
      return memoryChallenges.saveChallenge(challengeId, entry);
    },
    takeChallenge: (challengeId) => memoryChallenges.takeChallenge(challengeId),
  };

  const reports: Report[] = [];
  const config: PasskeyConfig<AppState> = {
    rpId,
    rpName: 'Example',
    expectedOrigin: origin,
    store,
    challenges,
    validateUsername: () => {
      interrupt('validateUsername');
      return null;
    },
    getSessionUserId: (state) => {
      interrupt('getSessionUserId');
      return state.sessionUserId;
    },
    onRegistered: ({ pendingUserId, username, ...credential }) => {
      interrupt('onRegistered');
      if (memory.createPasskey({ ...credential, userId: pendingUserId }) === 'duplicate') {
        throw new PasskeyAlreadyRegistered();
      }
      memory.usernames.set(pendingUserId, username);
      return Response.json({ userId: pendingUserId }, { status: 201 });
    },
    onAuthenticated: (userId) => {
      interrupt('onAuthenticated');
      return Response.json({ user: { userId } });
    },
    onError: (error, request) => {
      reports.push({ error, request });
    },
    ...settings,
  };

  const states: AppState[] = [];
  const app = new App<AppState>();
  app.use((context) => {
    context.state.sessionUserId = context.req.headers.get(sessionHeader);
    states.push(context.state);
    return context.next();
  });
  otherRoutes.before?.(app);
  const returned = passkeyAuth(app, config);
  otherRoutes.after?.(app);

  const handler = app.handler();
  const send = (request: Request): Promise<Response> => handler(request);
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
      `${registerPath}?${new URLSearchParams({ username }).toString()}`,
    );
    const { response, credential } = await authenticator.register(options);
    return {
      request: postRequest(registerPath, { challengeId, username, credential: response }),
      credential,
    };
  };

  const prepareAuthentication = async (credential: SoftCredential): Promise<Prepared> => {
    const { challengeId, options } = await begin<AuthenticationOptions>(authenticatePath);
    const response = await authenticator.authenticate(options, credential);
    return {
      request: postRequest(authenticatePath, { challengeId, credential: response }),
      credential,
    };
  };

  const prepareAddPasskey = async (userId: string): Promise<Prepared> => {
    const { challengeId, options } = await begin<RegistrationOptions>(addPasskeyPath, userId);
    const { response, credential } = await authenticator.register(options);
    return {
      request: postRequest(addPasskeyPath, { challengeId, credential: response }, userId),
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

  return {
    app,
    returned,
    memory,
    states,
    faults,
    reports,
    send,
    prepareRegistration,
    prepareAuthentication,
    prepareAddPasskey,
    register,
  };
}
