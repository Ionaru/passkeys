// Shared by the HTTP routes and the browser client, so that their URLs always line up. Internal: no entry point
// exports this file, only the two option types.

import type { PasskeyErrorTag } from '../api/errors.ts';

/** Endpoint paths of the three ceremonies. Each one begins with GET and finishes with POST. */
export interface PasskeyPaths {
  /** Creates an account with its first passkey. */
  readonly register: string;
  /** Adds a passkey to the signed-in account. */
  readonly addPasskey: string;
  /** Signs in with a passkey. */
  readonly authenticate: string;
}

/** Where the ceremony endpoints live. Give the server and the browser client the same values. */
export interface PasskeyEndpointConfig {
  /**
   * Prefix of every endpoint, starting with a slash, or empty for the root. Written as in a URL, so `/caf%C3%A9` for
   * `/café`. Defaults to `/api/auth`.
   */
  readonly basePath?: string;
  /** Overrides the last part of single endpoints, each starting with a slash. Defaults: `/register`, `/add-passkey` and `/authenticate`. */
  readonly paths?: Partial<PasskeyPaths>;
}

/** The JSON body of every error the routes answer with. */
export interface PasskeyErrorBody {
  /** Text for people. Do not branch on it. */
  readonly error: string;
  /** Present when a ceremony failed, absent for rejected input, a missing session and server faults. */
  readonly _tag?: PasskeyErrorTag;
}

const defaultBasePath = '/api/auth';

const defaultPaths: PasskeyPaths = {
  register: '/register',
  addPasskey: '/add-passkey',
  authenticate: '/authenticate',
};

/** Browsers read `//name` and `/\name` as another host, also when a tab or line break stands in between. */
const absolutePathPattern = /^\/(?![/\\])\S*$/;

/** The full path of each endpoint. Throws a `TypeError` for a path that is not on this site or that no request can have. */
export function resolvePaths(config: PasskeyEndpointConfig): PasskeyPaths {
  const base = (config.basePath ?? defaultBasePath).replace(/\/+$/, '');
  const resolve = (endpoint: keyof PasskeyPaths): string => {
    const ending = config.paths?.[endpoint] ?? defaultPaths[endpoint];
    const path = `${base}${ending}`;
    if ((ending !== '' && !ending.startsWith('/')) || !absolutePathPattern.test(path)) {
      throw new TypeError(
        `passkeys: basePath and the ${endpoint} path must each start with one slash, got "${path}"`,
      );
    }
    // A request has its path encoded and without `..`, and nothing after `?` or `#`.
    const requested = new URL(path, 'http://localhost').pathname;
    if (requested !== path) {
      throw new TypeError(
        `passkeys: the ${endpoint} path "${path}" is "${requested}" in a request, so it would never match`,
      );
    }
    return path;
  };
  return {
    register: resolve('register'),
    addPasskey: resolve('addPasskey'),
    authenticate: resolve('authenticate'),
  };
}
