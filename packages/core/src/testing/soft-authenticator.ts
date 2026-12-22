import { base64URLStringToBuffer, bufferToBase64URLString } from '@simplewebauthn/browser';

import type { AuthenticationResponse, RegistrationResponse } from '../api/types.ts';
import {
  concatenateBytes,
  encodeByteString,
  encodeInteger,
  encodeMap,
  encodeTextString,
} from './cbor.ts';

/** A passkey held by a software authenticator. */
export interface SoftCredential {
  /** Base64url credential ID. */
  readonly id: string;
  /** Base64url user handle, the `user.id` of the creation options. */
  readonly userHandle: string;
  /** The current signature counter. */
  counter: number;
}

/** Changes to what `register` puts in its response, to build wrong or unusual registrations. */
export interface SoftRegisterOverrides {
  /** Replaces the origin in the client data. */
  readonly origin?: string;
  /** Replaces the relying party ID that is hashed into the authenticator data. */
  readonly rpId?: string;
  /** Replaces the challenge of the options. */
  readonly challenge?: string;
  /** Authenticator data flags. Default 0x45: user present, user verified, attested data. */
  readonly flags?: number;
  /** COSE algorithm written into the key, default -7 (ES256). The key itself stays ES256. */
  readonly algorithm?: number;
  /** Base64url credential ID. Random by default. */
  readonly credentialId?: string;
  /** Length in bytes of the random credential ID, default 16. */
  readonly credentialIdLength?: number;
  /** Written into `response.transports`. The property is absent when not given. */
  readonly transports?: readonly string[];
  /** `crossOrigin` in the client data, default false. */
  readonly crossOrigin?: boolean;
  /** `topOrigin` in the client data. Absent when not given. */
  readonly topOrigin?: string;
}

/** Changes to what `authenticate` puts in its response, to build wrong or unusual sign-ins. */
export interface SoftAuthenticateOverrides {
  /** Replaces the origin in the client data. */
  readonly origin?: string;
  /** Replaces the relying party ID that is hashed into the authenticator data. */
  readonly rpId?: string;
  /** Replaces the challenge of the options. */
  readonly challenge?: string;
  /** Authenticator data flags. Default 0x05: user present, user verified. */
  readonly flags?: number;
  /** The signature counter to sign. Default: the credential's counter plus one. */
  readonly counter?: number;
  /** Default: the credential's user handle. Null leaves the property out. */
  readonly userHandle?: string | null;
  /** Replaces the response `id` only. `rawId` stays the credential's. */
  readonly id?: string;
  /** `crossOrigin` in the client data, default false. */
  readonly crossOrigin?: boolean;
  /** `topOrigin` in the client data. Absent when not given. */
  readonly topOrigin?: string;
  /** Changes the last byte of the signature. */
  readonly tamper?: boolean;
}

/** An authenticator in software, holding its own ES256 keys. */
export interface SoftAuthenticator {
  /** Creates a credential and the response to the creation options, which must have `user.id`. */
  readonly register: (
    options: { readonly challenge: string },
    overrides?: SoftRegisterOverrides,
  ) => Promise<{ readonly response: RegistrationResponse; readonly credential: SoftCredential }>;
  /** Signs in with a credential of this authenticator and stores the signed counter in it. */
  readonly authenticate: (
    options: { readonly challenge: string },
    credential: SoftCredential,
    overrides?: SoftAuthenticateOverrides,
  ) => Promise<AuthenticationResponse>;
}

const userPresentFlag = 0x01;
const userVerifiedFlag = 0x04;
const attestedDataFlag = 0x40;

const textEncoder = new TextEncoder();

function encodeBase64URL(bytes: Uint8Array<ArrayBuffer>): string {
  return bufferToBase64URLString(bytes.buffer);
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

function encodeUnsignedInteger(value: number, length: 2 | 4): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  if (length === 2) {
    view.setUint16(0, value);
  } else {
    view.setUint32(0, value);
  }
  return bytes;
}

function encodeCoseKey(publicKey: Uint8Array, algorithm: number): Uint8Array<ArrayBuffer> {
  // The raw public key is 0x04, then the x and y coordinates of 32 bytes each.
  return encodeMap([
    [encodeInteger(1), encodeInteger(2)],
    [encodeInteger(3), encodeInteger(algorithm)],
    [encodeInteger(-1), encodeInteger(1)],
    [encodeInteger(-2), encodeByteString(publicKey.subarray(1, 33))],
    [encodeInteger(-3), encodeByteString(publicKey.subarray(33, 65))],
  ]);
}

function encodeDerInteger(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) {
    start += 1;
  }
  const digits = bytes.subarray(start);
  const padding = (digits[0] ?? 0) & 0x80 ? [0] : [];
  return concatenateBytes(Uint8Array.of(0x02, padding.length + digits.length, ...padding), digits);
}

/** Turns the raw r and s that WebCrypto signs into the ASN.1 DER that WebAuthn expects. */
function encodeDerSignature(signature: Uint8Array): Uint8Array<ArrayBuffer> {
  const integers = concatenateBytes(
    encodeDerInteger(signature.subarray(0, 32)),
    encodeDerInteger(signature.subarray(32)),
  );
  return concatenateBytes(Uint8Array.of(0x30, integers.length), integers);
}

function encodeClientData(clientData: {
  readonly type: 'webauthn.create' | 'webauthn.get';
  readonly challenge: string;
  readonly origin: string;
  readonly crossOrigin: boolean;
  readonly topOrigin: string | undefined;
}): Uint8Array<ArrayBuffer> {
  // JSON.stringify leaves out an undefined topOrigin.
  return textEncoder.encode(JSON.stringify(clientData));
}

function readUserId(options: object): string {
  if (
    'user' in options &&
    typeof options.user === 'object' &&
    options.user !== null &&
    'id' in options.user &&
    typeof options.user.id === 'string'
  ) {
    return options.user.id;
  }
  throw new Error('The creation options have no user.id');
}

/**
 * Creates a software authenticator that builds real, verifiable ES256 WebAuthn responses with attestation `none`.
 * For tests only.
 *
 * It does not apply the rules of a browser: it ignores `excludeCredentials`, `pubKeyCredParams` and `rp.id` in the options,
 * and does not check that the origin fits the relying party ID. Test those in a real browser.
 */
export function createSoftAuthenticator(defaults: {
  readonly origin: string;
  readonly rpId: string;
}): SoftAuthenticator {
  const privateKeys = new Map<string, CryptoKey>();

  const register: SoftAuthenticator['register'] = async (options, overrides = {}) => {
    const userHandle = readUserId(options);
    const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ]);
    const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
    const credentialId =
      overrides.credentialId === undefined
        ? crypto.getRandomValues(new Uint8Array(overrides.credentialIdLength ?? 16))
        : new Uint8Array(base64URLStringToBuffer(overrides.credentialId));
    const id = encodeBase64URL(credentialId);

    const authenticatorData = concatenateBytes(
      await sha256(textEncoder.encode(overrides.rpId ?? defaults.rpId)),
      Uint8Array.of(overrides.flags ?? userPresentFlag | userVerifiedFlag | attestedDataFlag),
      encodeUnsignedInteger(0, 4),
      new Uint8Array(16), // AAGUID
      encodeUnsignedInteger(credentialId.length, 2),
      credentialId,
      encodeCoseKey(publicKey, overrides.algorithm ?? -7),
    );
    const attestationObject = encodeMap([
      [encodeTextString('fmt'), encodeTextString('none')],
      [encodeTextString('attStmt'), encodeMap([])],
      [encodeTextString('authData'), encodeByteString(authenticatorData)],
    ]);
    const clientDataJSON = encodeClientData({
      type: 'webauthn.create',
      challenge: overrides.challenge ?? options.challenge,
      origin: overrides.origin ?? defaults.origin,
      crossOrigin: overrides.crossOrigin ?? false,
      topOrigin: overrides.topOrigin,
    });

    privateKeys.set(id, keyPair.privateKey);

    return {
      response: {
        id,
        rawId: id,
        type: 'public-key',
        response: {
          clientDataJSON: encodeBase64URL(clientDataJSON),
          attestationObject: encodeBase64URL(attestationObject),
          ...(overrides.transports === undefined ? {} : { transports: overrides.transports }),
        },
      },
      credential: { id, userHandle, counter: 0 },
    };
  };

  const authenticate: SoftAuthenticator['authenticate'] = async (
    options,
    credential,
    overrides = {},
  ) => {
    const privateKey = privateKeys.get(credential.id);
    if (privateKey === undefined) {
      throw new Error('The soft authenticator did not create this credential');
    }
    const counter = overrides.counter ?? credential.counter + 1;
    credential.counter = counter;

    const authenticatorData = concatenateBytes(
      await sha256(textEncoder.encode(overrides.rpId ?? defaults.rpId)),
      Uint8Array.of(overrides.flags ?? userPresentFlag | userVerifiedFlag),
      encodeUnsignedInteger(counter, 4),
    );
    const clientDataJSON = encodeClientData({
      type: 'webauthn.get',
      challenge: overrides.challenge ?? options.challenge,
      origin: overrides.origin ?? defaults.origin,
      crossOrigin: overrides.crossOrigin ?? false,
      topOrigin: overrides.topOrigin,
    });
    const signature = encodeDerSignature(
      new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          privateKey,
          concatenateBytes(authenticatorData, await sha256(clientDataJSON)),
        ),
      ),
    );
    if (overrides.tamper === true) {
      const last = signature.length - 1;
      signature[last] = (signature[last] ?? 0) ^ 0x01;
    }
    const userHandle =
      overrides.userHandle === undefined ? credential.userHandle : overrides.userHandle;

    return {
      id: overrides.id ?? credential.id,
      rawId: credential.id,
      type: 'public-key',
      response: {
        clientDataJSON: encodeBase64URL(clientDataJSON),
        authenticatorData: encodeBase64URL(authenticatorData),
        signature: encodeBase64URL(signature),
        ...(userHandle === null ? {} : { userHandle }),
      },
    };
  };

  return { register, authenticate };
}
