// Drives the endpoints of the server's passkey routes: GET the options, run the browser prompt, POST the answer.

import { startAuthentication, startRegistration } from '@simplewebauthn/browser';

import { passkeyErrorStatus } from '../api/errors.ts';
import type { PasskeyErrorTag } from '../api/errors.ts';
import type { PasskeyChallenge } from '../api/types.ts';
import { resolvePaths } from '../shared/endpoints.ts';
import type { PasskeyEndpointConfig } from '../shared/endpoints.ts';
import { assertPasskeysSupported } from './browser-ceremony.ts';

/** Where the ceremony endpoints live. Give the server the same values. */
export type PasskeyClientConfig = PasskeyEndpointConfig;

/**
 * The three ceremonies. Each method rejects with a `PasskeyRequestError` when the server refuses, and with the browser's
 * own error when the prompt fails. In a browser without passkeys it rejects before it sends anything. Pass an error to
 * `toPasskeyFailure` to learn what went wrong with the prompt.
 */
export interface PasskeyClient {
  /** Creates an account with its first passkey. */
  register(username: string): Promise<{ userId: string }>;
  /** Signs in with a passkey. `User` is whatever the server answers with; it is not checked. */
  login<User = unknown>(): Promise<{ user: User }>;
  /** Adds a passkey to the signed-in account. */
  addPasskey(): Promise<{ credentialId: string }>;
}

/** The server answered a ceremony request with an error status. */
export class PasskeyRequestError extends Error {
  override readonly name: string = 'PasskeyRequestError';
  /** The HTTP status of the answer. */
  readonly status: number;
  /** Which ceremony failure this is, when the server named one. */
  readonly _tag: PasskeyErrorTag | undefined;

  constructor(message: string, status: number, tag?: PasskeyErrorTag) {
    super(message);
    this.status = status;
    this._tag = tag;
  }
}

function isPasskeyErrorTag(value: unknown): value is PasskeyErrorTag {
  return typeof value === 'string' && Object.hasOwn(passkeyErrorStatus, value);
}

async function toRequestError(response: Response): Promise<PasskeyRequestError> {
  const body: unknown = await response.json().catch(() => null);
  const { error, _tag } = (body ?? {}) as { readonly error?: unknown; readonly _tag?: unknown };
  return new PasskeyRequestError(
    typeof error === 'string' && error !== ''
      ? error
      : `Passkey request failed (${response.status})`,
    response.status,
    isPasskeyErrorTag(_tag) ? _tag : undefined,
  );
}

async function requestJson<Body>(url: string, requestOptions?: RequestInit): Promise<Body> {
  const response = await fetch(url, { ...requestOptions, credentials: 'same-origin' });
  if (!response.ok) {
    throw await toRequestError(response);
  }
  return (await response.json()) as Body;
}

/** Gets the options, runs the browser prompt and sends its answer. Only a new account has a username. */
async function runCeremony<Options, Result>(
  path: string,
  prompt: (settings: { optionsJSON: Options }) => Promise<unknown>,
  username?: string,
): Promise<Result> {
  assertPasskeysSupported();
  const query = username === undefined ? '' : `?username=${encodeURIComponent(username)}`;
  const { challengeId, options } = await requestJson<PasskeyChallenge<Options>>(path + query);
  const credential = await prompt({ optionsJSON: options });
  return await requestJson<Result>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // JSON.stringify leaves out an undefined username.
    body: JSON.stringify({ challengeId, username, credential }),
  });
}

/**
 * A client for the passkey endpoints. Its methods also work when taken off the object. Throws a `TypeError` for a path
 * that is not on this site.
 */
export function createPasskeyClient(config: PasskeyClientConfig = {}): PasskeyClient {
  const paths = resolvePaths(config);

  return {
    register: (username) => runCeremony(paths.register, startRegistration, username),
    login: () => runCeremony(paths.authenticate, startAuthentication),
    addPasskey: () => runCeremony(paths.addPasskey, startRegistration),
  };
}
