/** What the tests of the adapters share: an app's stores and hooks, and the browser's side of each ceremony. */
import { createMemoryChallengeStore } from '@ionaru/passkeys/server';
import type { PasskeyRoutesOptions } from '@ionaru/passkeys/server';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';
import type { SoftCredential } from '@ionaru/passkeys/testing';
import type { AuthenticationOptions, RegistrationOptions } from '@ionaru/passkeys/api';

import { createMemoryPasskeyStore } from './memory-passkey-store.ts';
import type { MemoryPasskeyStore } from './memory-passkey-store.ts';
import { origin, rpId } from './route-client.ts';

export interface MemoryHost {
  readonly memory: MemoryPasskeyStore;
  /** The settings of `passkeyAuth` that are the same in every framework. */
  readonly settings: Pick<
    PasskeyRoutesOptions<unknown>,
    | 'rpId'
    | 'rpName'
    | 'expectedOrigin'
    | 'store'
    | 'challenges'
    | 'onRegistered'
    | 'onAuthenticated'
  >;
}

export function createMemoryHost(): MemoryHost {
  const memory = createMemoryPasskeyStore();
  return {
    memory,
    settings: {
      rpId,
      rpName: 'Example',
      expectedOrigin: origin,
      store: memory,
      challenges: createMemoryChallengeStore(),
      onRegistered: ({ pendingUserId, username, ...credential }) => {
        memory.createPasskey({ ...credential, userId: pendingUserId });
        memory.usernames.set(pendingUserId, username);
        return Response.json({ userId: pendingUserId }, { status: 201 });
      },
      onAuthenticated: (userId) => Response.json({ user: { userId } }),
    },
  };
}

/** Puts a passkey in the store without a ceremony, so that a sign-in can begin. */
export function storePasskey(memory: MemoryPasskeyStore, userId: string): void {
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
}

export interface Prepared {
  /** The request that finishes the ceremony, ready to be sent. */
  readonly request: Request;
  readonly credential: SoftCredential;
}

export interface Ceremonies {
  readonly prepareRegistration: (username?: string) => Promise<Prepared>;
  readonly prepareAuthentication: (credential: SoftCredential) => Promise<Prepared>;
  readonly prepareAddPasskey: (userId: string) => Promise<Prepared>;
  /** Registers a passkey through the app. */
  readonly register: (username?: string) => Promise<SoftCredential>;
}

/** How a test reaches its app. The requests differ, because frameworks ask for different headers. */
export interface AppConnection {
  readonly send: (request: Request) => Promise<Response>;
  readonly getRequest: (path: string, sessionUserId?: string) => Request;
  readonly postRequest: (path: string, body: unknown, sessionUserId?: string) => Request;
  readonly basePath?: string | undefined;
}

export function createCeremonies(connection: AppConnection): Ceremonies {
  const { send, getRequest, postRequest, basePath = '/api/auth' } = connection;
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
    const path = `${basePath}/add-passkey`;
    const { challengeId, options } = await begin<RegistrationOptions>(path, userId);
    const { response, credential } = await authenticator.register(options);
    return {
      request: postRequest(path, { challengeId, credential: response }, userId),
      credential,
    };
  };

  const register = async (username?: string): Promise<SoftCredential> => {
    const { request, credential } = await prepareRegistration(username);
    const response = await send(request);
    if (response.status !== 201) {
      throw new Error(`Registration answered ${response.status}: ${await response.text()}`);
    }
    return credential;
  };

  return { prepareRegistration, prepareAuthentication, prepareAddPasskey, register };
}
