// Validates what a client sends before the WebAuthn library decodes it: the library's base64url decoder turns invalid
// text into other bytes instead of throwing. Only the fields below are passed on.

import { passkeyLimits } from '../api/limits.ts';
import type { AuthenticationResponse, RegistrationResponse } from '../api/types.ts';
import {
  PasskeyCredentialIdTooLong,
  PasskeyMissingCredentialId,
  PasskeyUnknownCredential,
  PasskeyVerificationFailed,
} from './errors.ts';

const base64UrlPattern = /^[A-Za-z0-9_-]+$/;

/** The base64url length of the longest credential ID. */
const credentialIdCharacters = Math.ceil((passkeyLimits.credentialIdBytes * 4) / 3);

const knownTransports: ReadonlySet<unknown> = new Set([
  'ble',
  'cable',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
]);

/** Whether this is non-empty base64url text without padding. */
export function isBase64Url(value: unknown, maximumCharacters: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maximumCharacters &&
    value.length % 4 !== 1 &&
    base64UrlPattern.test(value)
  );
}

/** The transports WebAuthn defines, each once. Anything else is dropped: they are only a hint for the browser. */
export function filterTransports(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((entry): entry is string => knownTransports.has(entry)))]
    : [];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function invalidField(field: string): PasskeyVerificationFailed {
  return new PasskeyVerificationFailed({
    cause: new TypeError(`The response has no valid ${field}`),
  });
}

function readBase64Url(
  source: Record<string, unknown>,
  field: string,
  maximumCharacters: number,
): string {
  const value = source[field];
  if (!isBase64Url(value, maximumCharacters)) {
    throw invalidField(field);
  }
  return value;
}

/** The parts both responses share. The library checks `rawId` and `type` itself. */
function readEnvelope(response: unknown): {
  readonly envelope: Pick<RegistrationResponse, 'id' | 'rawId' | 'type'>;
  readonly inner: Record<string, unknown>;
} {
  if (!isObject(response)) {
    throw invalidField('id');
  }
  const id = readBase64Url(response, 'id', credentialIdCharacters);
  const inner = response['response'];
  if (!isObject(inner)) {
    throw invalidField('response');
  }
  return {
    envelope: {
      id,
      rawId: readBase64Url(response, 'rawId', credentialIdCharacters),
      type: response['type'] as RegistrationResponse['type'],
    },
    inner,
  };
}

/** The credential ID of a sign-in response, to look the passkey up with. */
export function readCredentialId(response: unknown): string {
  const id = isObject(response) ? response['id'] : undefined;
  if (typeof id !== 'string' || id === '') {
    throw new PasskeyMissingCredentialId();
  }
  if (!isBase64Url(id, credentialIdCharacters)) {
    throw new PasskeyUnknownCredential();
  }
  return id;
}

export function readRegistrationResponse(response: unknown): RegistrationResponse {
  if (isObject(response)) {
    const id = response['id'];
    if (typeof id === 'string' && id.length > credentialIdCharacters) {
      throw new PasskeyCredentialIdTooLong();
    }
  }
  const { envelope, inner } = readEnvelope(response);
  return {
    ...envelope,
    response: {
      clientDataJSON: readBase64Url(inner, 'clientDataJSON', passkeyLimits.clientDataCharacters),
      attestationObject: readBase64Url(
        inner,
        'attestationObject',
        passkeyLimits.attestationObjectCharacters,
      ),
      transports: filterTransports(inner['transports']),
    },
  };
}

export function readAuthenticationResponse(response: unknown): AuthenticationResponse {
  const { envelope, inner } = readEnvelope(response);
  const { userHandle } = inner;
  // Some clients send null or an empty string when the authenticator returned no user handle.
  const hasUserHandle = userHandle !== undefined && userHandle !== null && userHandle !== '';
  return {
    ...envelope,
    response: {
      clientDataJSON: readBase64Url(inner, 'clientDataJSON', passkeyLimits.clientDataCharacters),
      authenticatorData: readBase64Url(
        inner,
        'authenticatorData',
        passkeyLimits.authenticatorDataCharacters,
      ),
      signature: readBase64Url(inner, 'signature', passkeyLimits.signatureCharacters),
      ...(hasUserHandle && {
        userHandle: readBase64Url(inner, 'userHandle', passkeyLimits.userHandleCharacters),
      }),
    },
  };
}
