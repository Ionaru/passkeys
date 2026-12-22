import { base64URLStringToBuffer, bufferToBase64URLString } from '@simplewebauthn/browser';
import { decodeAttestationObject, isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers';
import { expect, test } from 'vitest';

import type { AuthenticationResponse, RegistrationResponse } from '@ionaru/passkeys/api';
import {
  challengeTimeToLiveMilliseconds,
  createAuthenticationOptions,
  createRegistrationOptions,
  PasskeyError,
  userHandleFromUserId,
  verifyAuthentication,
  verifyRegistration,
} from '@ionaru/passkeys/server';
import type { RelyingPartyConfig, StoredPasskey } from '@ionaru/passkeys/server';
import { createSoftAuthenticator } from '@ionaru/passkeys/testing';
import type {
  SoftAuthenticateOverrides,
  SoftAuthenticator,
  SoftCredential,
  SoftRegisterOverrides,
} from '@ionaru/passkeys/testing';

const origin = 'https://example.com';
const rpId = 'example.com';
const partnerOrigin = 'https://partner.example';

const baseConfig: RelyingPartyConfig = { rpId, rpName: 'Example', expectedOrigin: origin };
const preferredConfig: RelyingPartyConfig = { ...baseConfig, userVerification: 'preferred' };

const user = { userId: 'user-1', username: 'ada' };
const userHandle = 'dXNlci0x';

const createAuthenticator = (): SoftAuthenticator => createSoftAuthenticator({ origin, rpId });

/** A registration response of a fresh software authenticator, not yet verified. */
const register = async (
  overrides?: SoftRegisterOverrides,
  relyingParty: RelyingPartyConfig = baseConfig,
  authenticator: SoftAuthenticator = createAuthenticator(),
) => {
  const options = await createRegistrationOptions(relyingParty, user);
  const { response, credential } = await authenticator.register(options, overrides);
  return { authenticator, response, credential, expectedChallenge: options.challenge };
};

const verifyRegistrationOf = (
  response: unknown,
  expectedChallenge: string,
  relyingParty: RelyingPartyConfig = baseConfig,
) => verifyRegistration(relyingParty, { response, expectedChallenge, userId: user.userId });

/** A verified registration, with the passkey a server would store for it. */
const enroll = async (authenticator: SoftAuthenticator = createAuthenticator()) => {
  const { response, credential, expectedChallenge } = await register(
    undefined,
    baseConfig,
    authenticator,
  );
  const verified = await verifyRegistrationOf(response, expectedChallenge);
  const passkey: StoredPasskey = { userId: user.userId, ...verified };
  return { authenticator, credential, passkey };
};

/** A sign-in response, not yet verified. */
const signIn = async (
  authenticator: SoftAuthenticator,
  credential: SoftCredential,
  overrides?: SoftAuthenticateOverrides,
  relyingParty: RelyingPartyConfig = baseConfig,
) => {
  const options = await createAuthenticationOptions(relyingParty);
  const response = await authenticator.authenticate(options, credential, overrides);
  return { response, expectedChallenge: options.challenge };
};

const verifyAuthenticationOf = (
  response: unknown,
  expectedChallenge: string,
  passkey: StoredPasskey,
  relyingParty: RelyingPartyConfig = baseConfig,
) => verifyAuthentication(relyingParty, { response, expectedChallenge, passkey });

const encodeText = (text: string): string =>
  bufferToBase64URLString(new TextEncoder().encode(text).buffer);

const decodeClientData = (clientDataJSON: string): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(base64URLStringToBuffer(clientDataJSON))) as Record<
    string,
    unknown
  >;

/** The same client data, padded with an unknown member to exactly the given number of bytes. */
const padClientData = (clientDataJSON: string, byteLength: number): string => {
  const clientData = decodeClientData(clientDataJSON);
  const unpaddedLength = JSON.stringify({ ...clientData, padding: '' }).length;
  return encodeText(
    JSON.stringify({ ...clientData, padding: 'x'.repeat(byteLength - unpaddedLength) }),
  );
};

const encodeBytes = (bytes: Uint8Array): string =>
  bufferToBase64URLString(new Uint8Array(bytes).buffer);

/** The same bytes with zero bytes appended, so that the base64url text has the given length. */
const padWithZeroBytes = (encoded: string, characterCount: number): string => {
  const padded = new Uint8Array((characterCount * 3) / 4);
  padded.set(new Uint8Array(base64URLStringToBuffer(encoded)));
  return encodeBytes(padded);
};

const hashBytes = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));

/**
 * A correctly signed Ed25519 sign-in whose authenticator data is filled up with an extension to the
 * given base64url length, with the passkey that belongs to it. Built by hand, because the data must
 * be signed and the software authenticator cannot add extensions.
 */
const signInWithLongAuthenticatorData = async (characterCount: number) => {
  const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const rawPublicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  // COSE key: kty OKP, alg -8, crv Ed25519, x of 32 bytes.
  const publicKey = encodeBytes(
    new Uint8Array([0xa4, 0x01, 0x01, 0x03, 0x27, 0x20, 0x06, 0x21, 0x58, 0x20, ...rawPublicKey]),
  );
  // 32 bytes of hash, 1 of flags, 4 of counter and 6 of extension map precede the filler.
  const fillerLength = (characterCount * 3) / 4 - 43;
  const authenticatorData = new Uint8Array([
    ...(await hashBytes(new TextEncoder().encode(rpId))),
    // User present, user verified, extension data.
    0x85,
    0x00,
    0x00,
    0x00,
    0x01,
    // A map with the one member "a": a byte string with a two byte length.
    0xa1,
    0x61,
    0x61,
    0x59,
    Math.floor(fillerLength / 256),
    fillerLength % 256,
    ...new Uint8Array(fillerLength),
  ]);
  const { challenge } = await createAuthenticationOptions(baseConfig);
  const clientData = new TextEncoder().encode(
    JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }),
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'Ed25519' },
      keyPair.privateKey,
      new Uint8Array([...authenticatorData, ...(await hashBytes(clientData))]),
    ),
  );
  const response = {
    id: 'AAAA',
    rawId: 'AAAA',
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: encodeBytes(clientData),
      authenticatorData: encodeBytes(authenticatorData),
      signature: encodeBytes(signature),
    },
  };
  const passkey: StoredPasskey = {
    userId: user.userId,
    credentialId: 'AAAA',
    publicKey,
    counter: 0,
    transports: null,
    userHandle: null,
  };
  return { response, expectedChallenge: challenge, passkey };
};

const withClientData = (response: RegistrationResponse, clientDataJSON: string) => ({
  ...response,
  response: { ...response.response, clientDataJSON },
});

/**
 * The same response with another signature counter, which the software authenticator always sets to 0. No signature covers
 * it, because the attestation is `none`. The counter follows the hash of the relying party ID and the flags.
 */
const withRegistrationCounter = async (response: RegistrationResponse, counter: number) => {
  const bytes = new Uint8Array(base64URLStringToBuffer(response.response.attestationObject));
  const hash = await hashBytes(new TextEncoder().encode(rpId));
  const hashStart = bytes.findIndex((_byte, index) =>
    hash.every((byte, offset) => bytes[index + offset] === byte),
  );
  expect(hashStart).toBeGreaterThan(0);
  new DataView(bytes.buffer).setUint32(hashStart + hash.length + 1, counter);
  return { ...response, response: { ...response.response, attestationObject: encodeBytes(bytes) } };
};

const withUserHandle = (response: AuthenticationResponse, handle: unknown) => ({
  ...response,
  response: { ...response.response, userHandle: handle },
});

const withCredentialId = <Response extends RegistrationResponse | AuthenticationResponse>(
  response: Response,
  credentialId: string,
): Response => ({ ...response, id: credentialId, rawId: credentialId });

const removed = Symbol('removed');

const replaceMember = (target: object, member: string, value: unknown): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...target };
  if (value === removed) {
    Reflect.deleteProperty(copy, member);
  } else {
    copy[member] = value;
  }
  return copy;
};

const nonResponses = [
  { description: 'null', value: null },
  { description: 'undefined', value: undefined },
  { description: 'a string', value: 'response' },
  { description: 'a number', value: 42 },
  { description: 'an array', value: [] },
  { description: 'an empty object', value: {} },
];

const fieldDefects: {
  readonly defect: string;
  readonly damage: (value: string) => unknown;
}[] = [
  { defect: 'missing', damage: () => removed },
  { defect: 'a number', damage: () => 42 },
  { defect: 'empty', damage: () => '' },
  { defect: 'written with a plus sign', damage: (value) => `+${value.slice(1)}` },
  { defect: 'written with a padding sign', damage: (value) => `${value}=` },
  { defect: 'written with a space', damage: (value) => `${value.slice(0, 4)} ${value.slice(4)}` },
  { defect: 'five characters long', damage: () => 'AAAAA' },
];

const credentialIdFields = [['id'], ['rawId'], ['id', 'rawId']];

const damagedCredentialIds = credentialIdFields.flatMap((members) =>
  fieldDefects.map((fieldDefect) => ({
    ...fieldDefect,
    members,
    field: members.join(' and '),
  })),
);

const damageCredentialId = (
  response: RegistrationResponse | AuthenticationResponse,
  members: readonly string[],
  damage: (value: string) => unknown,
): object => {
  let damaged: object = response;
  for (const member of members) {
    damaged = replaceMember(damaged, member, damage(response.id));
  }
  return damaged;
};

const unreadableClientData = [
  { description: 'base64url text that is not JSON', clientDataJSON: encodeText('not JSON') },
  { description: 'the JSON value null', clientDataJSON: encodeText('null') },
];

test('the challenge time to live is five minutes', () => {
  expect(challengeTimeToLiveMilliseconds).toBe(300_000);
});

test('registration options describe the relying party, the user and the required credential', async () => {
  const options = await createRegistrationOptions(baseConfig, user);

  expect(options.rp).toEqual({ name: 'Example', id: rpId });
  expect(options.user).toEqual({ id: userHandle, name: 'ada', displayName: 'ada' });
  expect(options.attestation).toBe('none');
  expect(options.authenticatorSelection?.residentKey).toBe('required');
  expect(options.authenticatorSelection?.userVerification).toBe('required');
  expect(options.timeout).toBe(300_000);
  expect(options.pubKeyCredParams.map((parameter) => parameter.alg)).toEqual([-8, -7, -257]);
});

test('registration options ask for the configured user verification', async () => {
  const options = await createRegistrationOptions(preferredConfig, user);

  expect(options.authenticatorSelection?.userVerification).toBe('preferred');
});

test('two calls for registration options give different challenges', async () => {
  const first = await createRegistrationOptions(baseConfig, user);
  const second = await createRegistrationOptions(baseConfig, user);

  expect(second.challenge).not.toBe(first.challenge);
});

test('an excluded credential keeps its ID and only its known transports', async () => {
  const options = await createRegistrationOptions(baseConfig, {
    ...user,
    excludeCredentials: [{ credentialId: 'AAAA', transports: ['internal', 'bogus'] }],
  });

  expect(options.excludeCredentials).toHaveLength(1);
  expect(options.excludeCredentials?.[0]?.id).toBe('AAAA');
  expect(options.excludeCredentials?.[0]?.transports).toEqual(['internal']);
});

test.each([
  { description: 'null', transports: null },
  { description: 'a JSON string', transports: '["internal"]' },
])(
  'an excluded credential whose transports are $description is listed without transports',
  async ({ transports }) => {
    const options = await createRegistrationOptions(baseConfig, {
      ...user,
      excludeCredentials: [
        { credentialId: 'AAAA', transports: transports as unknown as readonly string[] | null },
      ],
    });

    expect(options.excludeCredentials).toHaveLength(1);
    expect(options.excludeCredentials?.[0]?.id).toBe('AAAA');
    expect(options.excludeCredentials?.[0]?.transports).toBeUndefined();
  },
);

test('registration options without credentials to exclude have an empty exclude list', async () => {
  const options = await createRegistrationOptions(baseConfig, user);

  expect(options.excludeCredentials).toEqual([]);
});

test.each([
  { description: 'an empty username', input: { ...user, username: '' } },
  { description: 'a username of only spaces', input: { ...user, username: '  ' } },
  { description: 'an empty user ID', input: { ...user, userId: '' } },
  { description: 'a user ID of 65 bytes', input: { ...user, userId: 'a'.repeat(65) } },
  {
    description: 'a user ID of 33 characters and 66 bytes',
    input: { ...user, userId: 'é'.repeat(33) },
  },
])('registration options for $description are rejected with a TypeError', async ({ input }) => {
  await expect(createRegistrationOptions(baseConfig, input)).rejects.toBeInstanceOf(TypeError);
});

test('registration options accept a user ID of 64 bytes', async () => {
  await expect(
    createRegistrationOptions(baseConfig, { ...user, userId: 'a'.repeat(64) }),
  ).resolves.toHaveProperty('challenge');
});

test.each([
  { description: 'required by default', relyingParty: baseConfig, expected: 'required' },
  {
    description: 'preferred when configured',
    relyingParty: preferredConfig,
    expected: 'preferred',
  },
])(
  'authentication options have user verification $description and name no credential',
  async ({ relyingParty, expected }) => {
    const options = await createAuthenticationOptions(relyingParty);

    expect(options.rpId).toBe(rpId);
    expect(options.userVerification).toBe(expected);
    expect(options.timeout).toBe(300_000);
    expect(options.allowCredentials ?? []).toEqual([]);
  },
);

test('the user handle of a user ID is its base64url text', () => {
  expect(userHandleFromUserId('user-1')).toBe(userHandle);
});

test('the user handle of a user ID with multibyte characters has its UTF-8 bytes', () => {
  expect(userHandleFromUserId('zoë-€-😀')).toBe('em_Dqy3igqwt8J-YgA');
});

test.each([
  { description: 'an empty user ID', userId: '' },
  { description: 'a user ID of 65 bytes', userId: 'a'.repeat(65) },
])('the user handle of $description throws a TypeError', ({ userId }) => {
  expect(() => userHandleFromUserId(userId)).toThrow(TypeError);
});

test('a default registration response verifies and describes the new passkey', async () => {
  const { response, credential, expectedChallenge } = await register();
  const verified = await verifyRegistrationOf(response, expectedChallenge);

  expect(verified).toMatchObject({
    credentialId: credential.id,
    counter: 0,
    userHandle,
    backedUp: false,
    userVerified: true,
    transports: [],
  });
  expect(verified.publicKey).toMatch(/^[A-Za-z0-9_-]+$/u);
});

test('a verified registration has the signature counter of the authenticator', async () => {
  const { response, expectedChallenge } = await register();
  const verified = await verifyRegistrationOf(
    await withRegistrationCounter(response, 7),
    expectedChallenge,
  );

  expect(verified.counter).toBe(7);
});

test.each([
  {
    description: 'drops unknown and repeated values',
    transports: ['internal', 'bogus', 'internal', 'usb'],
    expected: ['internal', 'usb'],
  },
  {
    description: 'keeps every known value in the order of the response',
    transports: ['usb', 'smart-card', 'nfc', 'internal', 'hybrid', 'cable', 'ble'],
    expected: ['usb', 'smart-card', 'nfc', 'internal', 'hybrid', 'cable', 'ble'],
  },
])(
  'a verified registration $description among the transports',
  async ({ transports, expected }) => {
    const { response, expectedChallenge } = await register({ transports });
    const verified = await verifyRegistrationOf(response, expectedChallenge);

    expect(verified.transports).toEqual(expected);
  },
);

test.each([
  { description: 'a string', transports: 'internal' },
  { description: 'a number', transports: 7 },
  { description: 'an object', transports: { first: 'internal' } },
  { description: 'null', transports: null },
])(
  'transports that are $description instead of an array become an empty list',
  async ({ transports }) => {
    const { response, expectedChallenge } = await register();
    const verified = await verifyRegistrationOf(
      { ...response, response: { ...response.response, transports } },
      expectedChallenge,
    );

    expect(verified.transports).toEqual([]);
  },
);

test('a registration of a backed up passkey is reported as backed up', async () => {
  const { response, expectedChallenge } = await register({ flags: 0x5d });
  const verified = await verifyRegistrationOf(response, expectedChallenge);

  expect(verified.backedUp).toBe(true);
});

test.each<{ readonly description: string; readonly overrides: SoftRegisterOverrides }>([
  { description: 'another origin', overrides: { origin: 'https://other.example' } },
  { description: 'another relying party ID', overrides: { rpId: 'other.example' } },
  { description: 'another challenge', overrides: { challenge: 'b3RoZXItY2hhbGxlbmdl' } },
  { description: 'the algorithm -48', overrides: { algorithm: -48 } },
  { description: 'the algorithm -35', overrides: { algorithm: -35 } },
])('a registration response with $description fails with a cause', async ({ overrides }) => {
  const { response, expectedChallenge } = await register(overrides);
  const attempt = verifyRegistrationOf(response, expectedChallenge);

  await expect(attempt).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  await expect(attempt).rejects.toHaveProperty('cause', expect.anything());
});

test('a registration with the client data of a sign-in fails with a cause', async () => {
  const { authenticator, response, credential, expectedChallenge } = await register();
  const authentication = await authenticator.authenticate(
    { challenge: expectedChallenge },
    credential,
  );
  const attempt = verifyRegistrationOf(
    withClientData(response, authentication.response.clientDataJSON),
    expectedChallenge,
  );

  await expect(attempt).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  await expect(attempt).rejects.toHaveProperty('cause', expect.anything());
});

test('Security: a registration whose id and rawId are not the attested credential ID fails', async () => {
  const other = await register();
  const { response, expectedChallenge } = await register();
  const attempt = verifyRegistrationOf(
    withCredentialId(response, other.credential.id),
    expectedChallenge,
  );

  await expect(attempt).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
});

test('a registration without user verification is refused by default', async () => {
  const { response, expectedChallenge } = await register({ flags: 0x41 });

  await expect(verifyRegistrationOf(response, expectedChallenge)).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
});

test('a registration without user verification is accepted when it is only preferred', async () => {
  const { response, expectedChallenge } = await register({ flags: 0x41 }, preferredConfig);
  const verified = await verifyRegistrationOf(response, expectedChallenge, preferredConfig);

  expect(verified.userVerified).toBe(false);
});

test('a credential ID of 1023 bytes is accepted', async () => {
  const { response, credential, expectedChallenge } = await register({ credentialIdLength: 1023 });
  const verified = await verifyRegistrationOf(response, expectedChallenge);

  expect(verified.credentialId).toBe(credential.id);
});

test('a credential ID of 1024 bytes is too long', async () => {
  const { response, expectedChallenge } = await register({ credentialIdLength: 1024 });

  await expect(verifyRegistrationOf(response, expectedChallenge)).rejects.toMatchObject({
    _tag: 'PasskeyCredentialIdTooLong',
  });
});

test.each(nonResponses)('a registration response that is $description fails', async ({ value }) => {
  const { expectedChallenge } = await register();

  await expect(verifyRegistrationOf(value, expectedChallenge)).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
});

test('a registration response without its response member fails', async () => {
  const { response, expectedChallenge } = await register();

  await expect(
    verifyRegistrationOf(replaceMember(response, 'response', removed), expectedChallenge),
  ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
});

test.each(damagedCredentialIds)(
  'a registration response whose $field is $defect fails',
  async ({ members, damage }) => {
    const { response, expectedChallenge } = await register();

    await expect(
      verifyRegistrationOf(damageCredentialId(response, members, damage), expectedChallenge),
    ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  },
);

test.each(
  (['clientDataJSON', 'attestationObject'] as const).flatMap((field) =>
    fieldDefects.map((fieldDefect) => ({ ...fieldDefect, field })),
  ),
)('a registration response whose $field is $defect fails', async ({ field, damage }) => {
  const { response, expectedChallenge } = await register();
  const damaged = {
    ...response,
    response: replaceMember(response.response, field, damage(response.response[field])),
  };

  await expect(verifyRegistrationOf(damaged, expectedChallenge)).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
});

test('a registration response with client data of 4096 characters verifies', async () => {
  const { response, credential, expectedChallenge } = await register();
  const clientDataJSON = padClientData(response.response.clientDataJSON, 3072);
  const verified = await verifyRegistrationOf(
    withClientData(response, clientDataJSON),
    expectedChallenge,
  );

  expect(clientDataJSON).toHaveLength(4096);
  expect(verified.credentialId).toBe(credential.id);
});

test('a registration response with client data over 4096 characters fails', async () => {
  const { response, expectedChallenge } = await register();
  const clientDataJSON = padClientData(response.response.clientDataJSON, 3073);
  const attempt = verifyRegistrationOf(withClientData(response, clientDataJSON), expectedChallenge);

  expect(clientDataJSON.length).toBeGreaterThan(4096);
  await expect(attempt).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
});

test('a registration response with an attestation object of 16384 characters verifies', async () => {
  const { response, credential, expectedChallenge } = await register();
  const attestationObject = padWithZeroBytes(response.response.attestationObject, 16_384);
  const verified = await verifyRegistrationOf(
    { ...response, response: { ...response.response, attestationObject } },
    expectedChallenge,
  );

  expect(attestationObject).toHaveLength(16_384);
  expect(verified.credentialId).toBe(credential.id);
});

test('a registration response with an attestation object over 16384 characters fails', async () => {
  const { response, expectedChallenge } = await register();
  const attestationObject = padWithZeroBytes(response.response.attestationObject, 16_388);
  const attempt = verifyRegistrationOf(
    { ...response, response: { ...response.response, attestationObject } },
    expectedChallenge,
  );

  expect(attestationObject).toHaveLength(16_388);
  await expect(attempt).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
});

test.each(unreadableClientData)(
  'a registration response whose client data is $description fails',
  async ({ clientDataJSON }) => {
    const { response, expectedChallenge } = await register();

    await expect(
      verifyRegistrationOf(withClientData(response, clientDataJSON), expectedChallenge),
    ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  },
);

const withAttestationObject = (response: RegistrationResponse, value: Map<string, unknown>) => ({
  ...response,
  response: {
    ...response.response,
    attestationObject: isoBase64URL.fromBuffer(isoCBOR.encode(value as never)),
  },
});

test('an attestation that nobody asked for is not checked', async () => {
  const { response, credential, expectedChallenge } = await register();
  const { attestationObject } = response.response;
  const authData = decodeAttestationObject(isoBase64URL.toBuffer(attestationObject)).get(
    'authData',
  );
  // The library refuses an Apple attestation without certificates.
  const attested = new Map<string, unknown>([
    ['fmt', 'apple'],
    ['attStmt', new Map()],
    ['authData', authData],
  ]);

  const verified = await verifyRegistrationOf(
    withAttestationObject(response, attested),
    expectedChallenge,
  );

  expect(verified.credentialId).toBe(credential.id);
});

test('an attestation object without authenticator data fails', async () => {
  const { response, expectedChallenge } = await register();
  const empty = withAttestationObject(response, new Map([['fmt', 'none']]));

  await expect(verifyRegistrationOf(empty, expectedChallenge)).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
});

test('unknown extra fields in a registration response do not matter', async () => {
  const { response, credential, expectedChallenge } = await register();
  const verified = await verifyRegistrationOf(
    {
      ...response,
      unknownField: 'ignored',
      response: { ...response.response, anotherUnknownField: { nested: true } },
    },
    expectedChallenge,
  );

  expect(verified.credentialId).toBe(credential.id);
});

test('with several expected origins a registration from the second one verifies', async () => {
  const relyingParty = {
    ...baseConfig,
    expectedOrigin: [origin, 'https://app.example.com'],
  };
  const { response, credential, expectedChallenge } = await register(
    { origin: 'https://app.example.com' },
    relyingParty,
  );
  const verified = await verifyRegistrationOf(response, expectedChallenge, relyingParty);

  expect(verified.credentialId).toBe(credential.id);
});

test('a default sign-in verifies against the registered passkey', async () => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential);

  await expect(verifyAuthenticationOf(response, expectedChallenge, passkey)).resolves.toEqual({
    newCounter: 1,
    userVerified: true,
    backedUp: false,
  });
});

test('a sign-in with a backed up passkey is reported as backed up', async () => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential, { flags: 0x1d });
  const verified = await verifyAuthenticationOf(response, expectedChallenge, passkey);

  expect(verified.backedUp).toBe(true);
});

test.each([
  { stored: 5, signed: 6 },
  { stored: 0, signed: 0 },
])('a sign-in with counter $signed verifies when $stored is stored', async ({ stored, signed }) => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential, {
    counter: signed,
  });
  const verified = await verifyAuthenticationOf(response, expectedChallenge, {
    ...passkey,
    counter: stored,
  });

  expect(verified.newCounter).toBe(signed);
});

test.each([
  { stored: 5, signed: 5 },
  { stored: 5, signed: 4 },
  { stored: 1, signed: 0 },
])(
  'Security: a sign-in with counter $signed is refused when $stored is stored',
  async ({ stored, signed }) => {
    const { authenticator, credential, passkey } = await enroll();
    const { response, expectedChallenge } = await signIn(authenticator, credential, {
      counter: signed,
    });

    await expect(
      verifyAuthenticationOf(response, expectedChallenge, { ...passkey, counter: stored }),
    ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  },
);

test.each<{ readonly description: string; readonly overrides: SoftAuthenticateOverrides }>([
  { description: 'another origin', overrides: { origin: 'https://other.example' } },
  { description: 'another relying party ID', overrides: { rpId: 'other.example' } },
  { description: 'another challenge', overrides: { challenge: 'b3RoZXItY2hhbGxlbmdl' } },
  { description: 'a tampered signature', overrides: { tamper: true } },
])('Security: a sign-in with $description fails with a cause', async ({ overrides }) => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential, overrides);
  const attempt = verifyAuthenticationOf(response, expectedChallenge, passkey);

  await expect(attempt).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  await expect(attempt).rejects.toHaveProperty('cause', expect.anything());
});

test('Security: a sign-in signed by the key of another credential fails with a cause', async () => {
  const authenticator = createAuthenticator();
  const target = await enroll(authenticator);
  const other = await enroll(authenticator);
  const { response, expectedChallenge } = await signIn(authenticator, other.credential);
  const attempt = verifyAuthenticationOf(
    withCredentialId(response, target.credential.id),
    expectedChallenge,
    target.passkey,
  );

  await expect(attempt).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  await expect(attempt).rejects.toHaveProperty('cause', expect.anything());
});

test('Security: a sign-in with another user handle than the stored one is refused', async () => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential, {
    userHandle: 'AAAA',
  });

  await expect(verifyAuthenticationOf(response, expectedChallenge, passkey)).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
});

test.each([
  { description: 'no user handle', handle: removed },
  { description: 'a null user handle', handle: null },
  { description: 'an empty user handle', handle: '' },
])('a sign-in with $description is accepted', async ({ handle }) => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential);
  const changed = {
    ...response,
    response: replaceMember(response.response, 'userHandle', handle),
  };
  const verified = await verifyAuthenticationOf(changed, expectedChallenge, passkey);

  expect(verified.newCounter).toBe(1);
});

test.each([
  { description: 'null', stored: null },
  { description: 'absent', stored: removed },
])(
  'a passkey whose stored user handle is $description accepts any valid handle',
  async ({ stored }) => {
    const { authenticator, credential, passkey } = await enroll();
    const record = replaceMember(passkey, 'userHandle', stored) as unknown as StoredPasskey;

    // 86 characters are 64 bytes, the longest user handle that WebAuthn allows. 128 characters are
    // the longest text that is not refused.
    for (const handle of ['AAAA', 'A'.repeat(86), 'A'.repeat(128)]) {
      const { response, expectedChallenge } = await signIn(authenticator, credential, {
        userHandle: handle,
      });

      await expect(
        verifyAuthenticationOf(response, expectedChallenge, record),
      ).resolves.toHaveProperty('userVerified', true);
    }
  },
);

test.each([
  { description: 'not base64url text', handle: 'not base64url!' },
  { description: 'longer than 128 characters', handle: 'A'.repeat(130) },
])('a sign-in with a user handle that is $description is refused', async ({ handle }) => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential);

  await expect(
    verifyAuthenticationOf(withUserHandle(response, handle), expectedChallenge, {
      ...passkey,
      userHandle: null,
    }),
  ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
});

test('a sign-in without user verification is refused by default', async () => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential, { flags: 0x01 });

  await expect(verifyAuthenticationOf(response, expectedChallenge, passkey)).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
});

test('a sign-in without user verification is accepted when it is only preferred', async () => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(
    authenticator,
    credential,
    { flags: 0x01 },
    preferredConfig,
  );
  const verified = await verifyAuthenticationOf(
    response,
    expectedChallenge,
    passkey,
    preferredConfig,
  );

  expect(verified.userVerified).toBe(false);
});

test.each([
  { description: 'counter is the text "1"', damage: { counter: '1' } },
  { description: 'counter is NaN', damage: { counter: Number.NaN } },
  { description: 'counter is negative', damage: { counter: -1 } },
  { description: 'counter is a fraction', damage: { counter: 1.5 } },
  { description: 'counter is null', damage: { counter: null } },
  { description: 'public key is empty', damage: { publicKey: '' } },
  { description: 'public key is not base64url', damage: { publicKey: 'not base64url!' } },
  { description: 'public key decodes but is no key', damage: { publicKey: 'AAAA' } },
  { description: 'public key is a map without an algorithm', damage: { publicKey: 'oA' } },
  { description: 'credential ID differs from the response', damage: { credentialId: 'AAAA' } },
])('a stored passkey whose $description is a server fault', async ({ damage }) => {
  const { authenticator, credential, passkey } = await enroll();
  // A counter far above the stored ones, so that only the damaged record can be at fault.
  const { response, expectedChallenge } = await signIn(authenticator, credential, { counter: 10 });
  const record = { ...passkey, ...damage } as unknown as StoredPasskey;
  const attempt = verifyAuthenticationOf(response, expectedChallenge, record);

  await expect(attempt).rejects.toBeInstanceOf(Error);
  await expect(attempt).rejects.not.toBeInstanceOf(PasskeyError);
});

test.each(nonResponses)('a sign-in response that is $description fails', async ({ value }) => {
  const { passkey } = await enroll();
  const { challenge } = await createAuthenticationOptions(baseConfig);

  await expect(verifyAuthenticationOf(value, challenge, passkey)).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
});

test('a sign-in response without its response member fails', async () => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential);

  await expect(
    verifyAuthenticationOf(
      replaceMember(response, 'response', removed),
      expectedChallenge,
      passkey,
    ),
  ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
});

test.each(damagedCredentialIds)(
  'a sign-in response whose $field is $defect fails',
  async ({ members, damage }) => {
    const { authenticator, credential, passkey } = await enroll();
    const { response, expectedChallenge } = await signIn(authenticator, credential);

    await expect(
      verifyAuthenticationOf(
        damageCredentialId(response, members, damage),
        expectedChallenge,
        passkey,
      ),
    ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  },
);

test.each(
  (['clientDataJSON', 'authenticatorData', 'signature'] as const).flatMap((field) =>
    fieldDefects.map((fieldDefect) => ({ ...fieldDefect, field })),
  ),
)('a sign-in response whose $field is $defect fails', async ({ field, damage }) => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential);
  const damaged = {
    ...response,
    response: replaceMember(response.response, field, damage(response.response[field])),
  };

  await expect(verifyAuthenticationOf(damaged, expectedChallenge, passkey)).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
});

test('a correctly signed sign-in with client data over 4096 characters fails', async () => {
  const { authenticator, credential, passkey } = await enroll();
  // A long challenge makes long client data that is still signed and expected.
  const challenge = 'A'.repeat(4096);
  const response = await authenticator.authenticate({ challenge }, credential);

  expect(response.response.clientDataJSON.length).toBeGreaterThan(4096);
  await expect(verifyAuthenticationOf(response, challenge, passkey)).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
});

test('a sign-in response with a signature of 1024 characters verifies', async () => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential);
  const signature = padWithZeroBytes(response.response.signature, 1024);
  const verified = await verifyAuthenticationOf(
    { ...response, response: { ...response.response, signature } },
    expectedChallenge,
    passkey,
  );

  expect(signature).toHaveLength(1024);
  expect(verified.newCounter).toBe(1);
});

test('a sign-in response whose signature is over 1024 characters fails', async () => {
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(authenticator, credential);
  const signature = padWithZeroBytes(response.response.signature, 1028);
  const attempt = verifyAuthenticationOf(
    { ...response, response: { ...response.response, signature } },
    expectedChallenge,
    passkey,
  );

  expect(signature).toHaveLength(1028);
  await expect(attempt).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
});

test('a correctly signed sign-in with authenticator data of 4096 characters verifies', async () => {
  const { response, expectedChallenge, passkey } = await signInWithLongAuthenticatorData(4096);

  expect(response.response.authenticatorData).toHaveLength(4096);
  await expect(
    verifyAuthenticationOf(response, expectedChallenge, passkey),
  ).resolves.toHaveProperty('newCounter', 1);
});

test('a correctly signed sign-in with authenticator data over 4096 characters fails', async () => {
  const { response, expectedChallenge, passkey } = await signInWithLongAuthenticatorData(4100);

  expect(response.response.authenticatorData).toHaveLength(4100);
  await expect(verifyAuthenticationOf(response, expectedChallenge, passkey)).rejects.toMatchObject({
    _tag: 'PasskeyVerificationFailed',
  });
});

test.each(unreadableClientData)(
  'a sign-in response whose client data is $description fails',
  async ({ clientDataJSON }) => {
    const { authenticator, credential, passkey } = await enroll();
    const { response, expectedChallenge } = await signIn(authenticator, credential);
    const changed = { ...response, response: { ...response.response, clientDataJSON } };

    await expect(verifyAuthenticationOf(changed, expectedChallenge, passkey)).rejects.toMatchObject(
      { _tag: 'PasskeyVerificationFailed' },
    );
  },
);

test('with several expected origins a sign-in from the second one verifies', async () => {
  const relyingParty = {
    ...baseConfig,
    expectedOrigin: [origin, 'https://app.example.com'],
  };
  const { authenticator, credential, passkey } = await enroll();
  const { response, expectedChallenge } = await signIn(
    authenticator,
    credential,
    { origin: 'https://app.example.com' },
    relyingParty,
  );
  const verified = await verifyAuthenticationOf(response, expectedChallenge, passkey, relyingParty);

  expect(verified.newCounter).toBe(1);
});

const partnerConfig: RelyingPartyConfig = { ...baseConfig, expectedTopOrigin: partnerOrigin };
const partnerListConfig: RelyingPartyConfig = {
  ...baseConfig,
  expectedTopOrigin: ['https://first.example', partnerOrigin],
};

const refusedFrames = [
  {
    description: 'no top origin while none is expected',
    relyingParty: baseConfig,
    overrides: { crossOrigin: true },
  },
  {
    description: 'a top origin while none is expected',
    relyingParty: baseConfig,
    overrides: { crossOrigin: true, topOrigin: partnerOrigin },
  },
  {
    description: 'another top origin than the expected one',
    relyingParty: partnerConfig,
    overrides: { crossOrigin: true, topOrigin: 'https://other.example' },
  },
  {
    description: 'a top origin outside the expected list',
    relyingParty: partnerListConfig,
    overrides: { crossOrigin: true, topOrigin: 'https://other.example' },
  },
];

const acceptedFrames = [
  {
    description: 'the expected top origin',
    relyingParty: partnerConfig,
    overrides: { crossOrigin: true, topOrigin: partnerOrigin },
  },
  {
    description: 'no top origin while one is expected',
    relyingParty: partnerConfig,
    overrides: { crossOrigin: true },
  },
  {
    description: 'a top origin from the expected list',
    relyingParty: partnerListConfig,
    overrides: { crossOrigin: true, topOrigin: partnerOrigin },
  },
];

test.each(refusedFrames)(
  'Security: a cross-origin registration with $description is refused',
  async ({ relyingParty, overrides }) => {
    const { response, expectedChallenge } = await register(overrides, relyingParty);

    await expect(
      verifyRegistrationOf(response, expectedChallenge, relyingParty),
    ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  },
);

test.each(acceptedFrames)(
  'a cross-origin registration with $description verifies',
  async ({ relyingParty, overrides }) => {
    const { response, credential, expectedChallenge } = await register(overrides, relyingParty);
    const verified = await verifyRegistrationOf(response, expectedChallenge, relyingParty);

    expect(verified.credentialId).toBe(credential.id);
  },
);

test.each(refusedFrames)(
  'Security: a cross-origin sign-in with $description is refused',
  async ({ relyingParty, overrides }) => {
    const { authenticator, credential, passkey } = await enroll();
    const { response, expectedChallenge } = await signIn(
      authenticator,
      credential,
      overrides,
      relyingParty,
    );

    await expect(
      verifyAuthenticationOf(response, expectedChallenge, passkey, relyingParty),
    ).rejects.toMatchObject({ _tag: 'PasskeyVerificationFailed' });
  },
);

test.each(acceptedFrames)(
  'a cross-origin sign-in with $description verifies',
  async ({ relyingParty, overrides }) => {
    const { authenticator, credential, passkey } = await enroll();
    const { response, expectedChallenge } = await signIn(
      authenticator,
      credential,
      overrides,
      relyingParty,
    );
    const verified = await verifyAuthenticationOf(
      response,
      expectedChallenge,
      passkey,
      relyingParty,
    );

    expect(verified.newCounter).toBe(1);
  },
);
