// The browser's part of the ceremonies: runs the prompt and names what went wrong, without rejecting.

import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/browser';

import type { AuthenticationOptions, RegistrationOptions } from '../api/types.ts';

/** Why a browser ceremony produced no response. */
// oxlint-disable-next-line eslint/no-redeclare -- a const object and the union of its values
export const PasskeyFailure = {
  /** The user dismissed the prompt, it timed out or it was aborted. */
  Cancelled: 'cancelled',
  /** The authenticator already holds a passkey for this account. */
  AlreadyRegistered: 'already_registered',
  /** The browser or the authenticator cannot do what was asked. */
  Unsupported: 'unsupported',
  /** The options do not fit this website, such as a wrong relying party ID. */
  Misconfigured: 'misconfigured',
  /** Anything else. */
  Failed: 'failed',
} as const;

/** Why a browser ceremony produced no response. */
export type PasskeyFailure = (typeof PasskeyFailure)[keyof typeof PasskeyFailure];

/** Which of the two outcomes a `CeremonyResult` is. */
// oxlint-disable-next-line eslint/no-redeclare -- a const object and the union of its values
export const CeremonyResultTag = {
  /** The browser answered. */
  Ok: 'Ok',
  /** There is no answer. */
  Failed: 'Failed',
} as const;

/** Which of the two outcomes a `CeremonyResult` is. */
export type CeremonyResultTag = (typeof CeremonyResultTag)[keyof typeof CeremonyResultTag];

/** The outcome of a browser ceremony: the response for the server, or why there is none. */
export type CeremonyResult<BrowserResponse> =
  | { readonly _tag: 'Ok'; readonly response: BrowserResponse }
  | { readonly _tag: 'Failed'; readonly failure: PasskeyFailure; readonly cause: unknown };

const browserUnsupportedCode = 'ERROR_PASSKEYS_UNSUPPORTED';

/**
 * By the `name` or the `code` of an error. A `WebAuthnError` has the name of the browser's error behind it, so a
 * dismissed prompt (`ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY`) is found by its name.
 */
const failures: ReadonlyMap<unknown, PasskeyFailure> = new Map<unknown, PasskeyFailure>([
  ['NotAllowedError', PasskeyFailure.Cancelled],
  ['AbortError', PasskeyFailure.Cancelled],
  ['ERROR_CEREMONY_ABORTED', PasskeyFailure.Cancelled],
  ['ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED', PasskeyFailure.AlreadyRegistered],
  [browserUnsupportedCode, PasskeyFailure.Unsupported],
  ['ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT', PasskeyFailure.Unsupported],
  ['ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT', PasskeyFailure.Unsupported],
  ['ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG', PasskeyFailure.Unsupported],
  ['ERROR_INVALID_DOMAIN', PasskeyFailure.Misconfigured],
  ['ERROR_INVALID_RP_ID', PasskeyFailure.Misconfigured],
  ['ERROR_INVALID_USER_ID_LENGTH', PasskeyFailure.Misconfigured],
  ['ERROR_MALFORMED_PUBKEYCREDPARAMS', PasskeyFailure.Misconfigured],
]);

/** Names what went wrong with a browser ceremony, from the error it threw. */
export function toPasskeyFailure(error: unknown): PasskeyFailure {
  const { name, code } = (error ?? {}) as { readonly name?: unknown; readonly code?: unknown };
  return failures.get(name) ?? failures.get(code) ?? PasskeyFailure.Failed;
}

/** Whether this browser can create and use passkeys. */
export function passkeysSupported(): boolean {
  return browserSupportsWebAuthn();
}

/** Throws in a browser without passkeys, so that a ceremony it cannot finish does not start. */
export function assertPasskeysSupported(): void {
  if (!passkeysSupported()) {
    throw Object.assign(new Error('This browser does not support passkeys'), {
      code: browserUnsupportedCode,
    });
  }
}

async function runCeremony<BrowserResponse>(
  start: () => Promise<BrowserResponse>,
): Promise<CeremonyResult<BrowserResponse>> {
  try {
    assertPasskeysSupported();
    return { _tag: CeremonyResultTag.Ok, response: await start() };
  } catch (error) {
    return { _tag: CeremonyResultTag.Failed, failure: toPasskeyFailure(error), cause: error };
  }
}

/** Asks the browser to create a passkey. Never rejects. */
export function createPasskey(
  options: RegistrationOptions,
): Promise<CeremonyResult<RegistrationResponseJSON>> {
  return runCeremony(() => startRegistration({ optionsJSON: options }));
}

/** Asks the browser to sign in with a passkey. Never rejects. */
export function usePasskey(
  options: AuthenticationOptions,
): Promise<CeremonyResult<AuthenticationResponseJSON>> {
  return runCeremony(() => startAuthentication({ optionsJSON: options }));
}
