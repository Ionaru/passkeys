// Validates what a client sends before the WebAuthn library decodes it: the library's base64url decoder turns invalid
// text into other bytes instead of throwing. Only the fields below are passed on.

import { passkeyLimits } from '../api/limits.ts';
import type { AuthenticationResponse, RegistrationResponse } from '../api/types.ts';
import { PasskeyError, verificationFailed } from './errors.ts';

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

/** The fields of an object. Anything else has none, so reading one from it fails like a missing field. */
function fieldsOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function readBase64Url(
  fields: Record<string, unknown>,
  name: string,
  maximumCharacters: number,
): string {
  const value = fields[name];
  if (!isBase64Url(value, maximumCharacters)) {
    throw verificationFailed(`The response has no valid ${name}`);
  }
  return value;
}

/** The parts both responses share. The library checks `rawId` and `type` itself. */
function readEnvelope(response: unknown): Pick<RegistrationResponse, 'id' | 'rawId' | 'type'> {
  const fields = fieldsOf(response);
  return {
    id: readBase64Url(fields, 'id', credentialIdCharacters),
    rawId: readBase64Url(fields, 'rawId', credentialIdCharacters),
    type: fields['type'] as RegistrationResponse['type'],
  };
}

/** The credential ID of a sign-in response, to look the passkey up with. */
export function readCredentialId(response: unknown): string {
  const { id } = fieldsOf(response);
  if (typeof id !== 'string' || id === '') {
    throw new PasskeyError('PasskeyMissingCredentialId');
  }
  if (!isBase64Url(id, credentialIdCharacters)) {
    throw new PasskeyError('PasskeyUnknownCredential');
  }
  return id;
}

export function readRegistrationResponse(response: unknown): RegistrationResponse {
  const { id, response: inner } = fieldsOf(response);
  if (typeof id === 'string' && id.length > credentialIdCharacters) {
    throw new PasskeyError('PasskeyCredentialIdTooLong');
  }
  const fields = fieldsOf(inner);
  return {
    ...readEnvelope(response),
    response: {
      clientDataJSON: readBase64Url(fields, 'clientDataJSON', passkeyLimits.clientDataCharacters),
      attestationObject: readBase64Url(
        fields,
        'attestationObject',
        passkeyLimits.attestationObjectCharacters,
      ),
      transports: filterTransports(fields['transports']),
    },
  };
}

export function readAuthenticationResponse(response: unknown): AuthenticationResponse {
  const fields = fieldsOf(fieldsOf(response)['response']);
  const { userHandle } = fields;
  // Some clients send null or an empty string when the authenticator returned no user handle.
  const hasUserHandle = userHandle !== undefined && userHandle !== null && userHandle !== '';
  return {
    ...readEnvelope(response),
    response: {
      clientDataJSON: readBase64Url(fields, 'clientDataJSON', passkeyLimits.clientDataCharacters),
      authenticatorData: readBase64Url(
        fields,
        'authenticatorData',
        passkeyLimits.authenticatorDataCharacters,
      ),
      signature: readBase64Url(fields, 'signature', passkeyLimits.signatureCharacters),
      ...(hasUserHandle && {
        userHandle: readBase64Url(fields, 'userHandle', passkeyLimits.userHandleCharacters),
      }),
    },
  };
}
