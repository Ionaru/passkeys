// The verification layer: everything WebAuthn, without storage and without a clock. The ceremonies build on it, and so
// can a host that brings its own orchestration.

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  SimpleWebAuthnError,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import {
  cose,
  decodeClientDataJSON,
  decodeCredentialPublicKey,
  isoBase64URL,
} from '@simplewebauthn/server/helpers';

import { passkeyLimits } from '../api/limits.ts';
import type { AuthenticationOptions, RegistrationOptions } from '../api/types.ts';
import { PasskeyVerificationFailed } from './errors.ts';
import type { RelyingPartyConfig } from './relying-party.ts';
import {
  filterTransports,
  isBase64Url,
  readAuthenticationResponse,
  readRegistrationResponse,
} from './response.ts';
import type { StoredPasskey, VerifiedCredential } from './store.ts';

/** How long a user has to finish a ceremony: five minutes. */
export const challengeTimeToLiveMilliseconds: number = 300_000;

/**
 * Ed25519, ES256 and RS256. Fixed, because the library's default depends on the runtime: it adds algorithms where
 * they are supported, and a passkey using one of those could not sign in on another runtime.
 */
const supportedAlgorithms: readonly number[] = [-8, -7, -257];

/** Input of `createRegistrationOptions`. */
export interface RegistrationOptionsInput {
  /**
   * The account the passkey is for. Becomes the user handle, which the authenticator stores in readable form: use an
   * opaque ID of at most 64 bytes, never an email address or another personal detail.
   */
  readonly userId: string;
  /** The account name authenticators show. */
  readonly username: string;
  /** Passkeys the account already has. The browser then refuses an authenticator that holds one of them. */
  readonly excludeCredentials?: readonly Pick<StoredPasskey, 'credentialId' | 'transports'>[];
}

/** Input of `verifyRegistration`. */
export interface VerifyRegistrationInput {
  /** The browser's response, as received. It is validated here. */
  readonly response: unknown;
  readonly expectedChallenge: string;
  /** The `userId` the options were created with. */
  readonly userId: string;
}

/** Input of `verifyAuthentication`. */
export interface VerifyAuthenticationInput {
  /** The browser's response, as received. It is validated here. */
  readonly response: unknown;
  readonly expectedChallenge: string;
  /** The stored passkey with the response's credential ID. */
  readonly passkey: StoredPasskey;
}

/** What a verified sign-in yields. */
export interface VerifiedAuthentication {
  /** Store this with a compare-and-set against the counter that was verified. */
  readonly newCounter: number;
  /** Whether the authenticator verified the user. Always true when `userVerification` is `required`. */
  readonly userVerified: boolean;
  /** Whether the passkey is synced or backed up now. This can change over the life of a passkey. */
  readonly backedUp: boolean;
}

function encodeUserId(userId: string): Uint8Array<ArrayBuffer> {
  const bytes = new TextEncoder().encode(userId);
  if (bytes.length === 0 || bytes.length > passkeyLimits.userHandleBytes) {
    throw new TypeError(
      `passkeys: the user ID must be 1 to ${passkeyLimits.userHandleBytes} bytes, got ${bytes.length}`,
    );
  }
  return bytes;
}

/** The user handle that belongs to a user ID: its UTF-8 bytes as base64url. Throws a `TypeError` above 64 bytes. */
export function userHandleFromUserId(userId: string): string {
  return isoBase64URL.fromBuffer(encodeUserId(userId));
}

/** The options for creating a passkey. They carry the challenge. */
export async function createRegistrationOptions(
  config: RelyingPartyConfig,
  input: RegistrationOptionsInput,
): Promise<RegistrationOptions> {
  if (input.username.trim() === '') {
    throw new TypeError('passkeys: the username must not be blank');
  }
  return await generateRegistrationOptions({
    rpName: config.rpName,
    rpID: config.rpId,
    userID: encodeUserId(input.userId),
    userName: input.username,
    userDisplayName: input.username,
    attestationType: 'none',
    authenticatorSelection: {
      residentKey: 'required',
      userVerification: config.userVerification ?? 'required',
    },
    excludeCredentials: (input.excludeCredentials ?? []).map((passkey) => {
      const transports = filterTransports(passkey.transports);
      return { id: passkey.credentialId, ...(transports.length > 0 && { transports }) };
    }),
    supportedAlgorithmIDs: [...supportedAlgorithms],
    timeout: challengeTimeToLiveMilliseconds,
  });
}

/** The options for signing in with any passkey of this site. They carry the challenge. */
export async function createAuthenticationOptions(
  config: RelyingPartyConfig,
): Promise<AuthenticationOptions> {
  return await generateAuthenticationOptions({
    rpID: config.rpId,
    userVerification: config.userVerification ?? 'required',
    timeout: challengeTimeToLiveMilliseconds,
  });
}

function toMutable(value: string | readonly string[]): string | string[] {
  return typeof value === 'string' ? value : [...value];
}

/** The settings both library calls share. */
function expectations(config: RelyingPartyConfig): {
  expectedOrigin: string | string[];
  expectedRPID: string;
  requireUserVerification: boolean;
  expectedTopOrigin?: string | string[];
} {
  return {
    expectedOrigin: toMutable(config.expectedOrigin),
    expectedRPID: config.rpId,
    requireUserVerification: config.userVerification !== 'preferred',
    ...(config.expectedTopOrigin !== undefined && {
      expectedTopOrigin: toMutable(config.expectedTopOrigin),
    }),
  };
}

/**
 * The library refuses a cross-origin iframe only when the browser reports the outer site, which Safari does not. So
 * refuse it here when no outer site is configured.
 */
function assertNotFramed(config: RelyingPartyConfig, clientData: string): void {
  if (config.expectedTopOrigin === undefined && decodeClientDataJSON(clientData).crossOrigin) {
    throw new Error('The ceremony ran in a cross-origin iframe, and expectedTopOrigin is not set');
  }
}

/** The library throws on every response it refuses. Only a bad setting or stored record is the server's own fault. */
function toFailure(error: unknown): unknown {
  return error instanceof SimpleWebAuthnError && error.code === 'BAD_ARGUMENT'
    ? error
    : new PasskeyVerificationFailed({ cause: error });
}

/**
 * Verifies the browser's response to a registration.
 *
 * Throws `PasskeyCredentialIdTooLong` or `PasskeyVerificationFailed`. The credential ID is chosen by the client: before
 * storing the result, make sure no user has it yet.
 */
export async function verifyRegistration(
  config: RelyingPartyConfig,
  input: VerifyRegistrationInput,
): Promise<VerifiedCredential> {
  const userHandle = userHandleFromUserId(input.userId);
  const response = readRegistrationResponse(input.response);

  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    assertNotFramed(config, response.response.clientDataJSON);
    verification = await verifyRegistrationResponse({
      ...expectations(config),
      response: {
        ...response,
        response: {
          ...response.response,
          transports: response.response.transports as AuthenticatorTransport[],
        },
        clientExtensionResults: {},
      },
      expectedChallenge: input.expectedChallenge,
      supportedAlgorithmIDs: [...supportedAlgorithms],
    });
  } catch (error) {
    throw toFailure(error);
  }
  if (!verification.verified) {
    throw new PasskeyVerificationFailed({ cause: new Error('The attestation is not valid') });
  }

  const { credential, credentialBackedUp, userVerified } = verification.registrationInfo;
  // The library compares the response's `id` with its `rawId` only, never with the ID inside the authenticator data,
  // which is the one that gets stored.
  if (credential.id !== response.id) {
    throw new PasskeyVerificationFailed({
      cause: new Error('The credential ID does not match the authenticator data'),
    });
  }
  return {
    credentialId: credential.id,
    publicKey: isoBase64URL.fromBuffer(credential.publicKey),
    counter: credential.counter,
    transports: filterTransports(credential.transports),
    userHandle,
    backedUp: credentialBackedUp,
    userVerified,
  };
}

/** The stored public key as bytes. A record that cannot be right is a server fault, not a failed sign-in. */
function readStoredPublicKey(passkey: StoredPasskey): Uint8Array<ArrayBuffer> {
  if (!Number.isSafeInteger(passkey.counter) || passkey.counter < 0) {
    throw new Error('The stored passkey has no valid counter: it must be a non-negative number');
  }
  if (!isBase64Url(passkey.publicKey, Number.POSITIVE_INFINITY)) {
    throw new Error('The stored passkey has no valid public key: it must be base64url text');
  }
  const publicKey = isoBase64URL.toBuffer(passkey.publicKey);
  let algorithm: unknown;
  try {
    algorithm = decodeCredentialPublicKey(publicKey).get(cose.COSEKEYS.alg);
  } catch (error) {
    throw new Error('The stored passkey has no valid public key: it cannot be decoded', {
      cause: error,
    });
  }
  if (typeof algorithm !== 'number') {
    throw new Error('The stored passkey has no valid public key: it names no algorithm');
  }
  return publicKey;
}

/**
 * Verifies the browser's response to a sign-in against the stored passkey.
 *
 * Throws `PasskeyVerificationFailed`. Any other error is a server fault, such as a corrupt stored passkey. When both the
 * passkey and the response have a user handle they must be equal. A response without one is accepted: the signature
 * does not cover the user handle, so an attacker would just leave it out.
 */
export async function verifyAuthentication(
  config: RelyingPartyConfig,
  input: VerifyAuthenticationInput,
): Promise<VerifiedAuthentication> {
  const { passkey } = input;
  const response = readAuthenticationResponse(input.response);
  if (passkey.credentialId !== response.id) {
    throw new Error('The stored passkey has another credential ID than the response');
  }
  const publicKey = readStoredPublicKey(passkey);

  const { userHandle } = response.response;
  if (passkey.userHandle && userHandle !== undefined && userHandle !== passkey.userHandle) {
    throw new PasskeyVerificationFailed({
      cause: new Error('The user handle does not belong to the stored passkey'),
    });
  }

  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    assertNotFramed(config, response.response.clientDataJSON);
    verification = await verifyAuthenticationResponse({
      ...expectations(config),
      response: { ...response, clientExtensionResults: {} },
      expectedChallenge: input.expectedChallenge,
      credential: { id: passkey.credentialId, publicKey, counter: passkey.counter },
    });
  } catch (error) {
    throw toFailure(error);
  }
  if (!verification.verified) {
    throw new PasskeyVerificationFailed({ cause: new Error('The signature is not valid') });
  }

  const { newCounter, userVerified, credentialBackedUp } = verification.authenticationInfo;
  return { newCounter, userVerified, backedUp: credentialBackedUp };
}
