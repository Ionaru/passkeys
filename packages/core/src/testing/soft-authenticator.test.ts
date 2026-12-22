import { base64URLStringToBuffer } from '@simplewebauthn/browser';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
  WebAuthnCredential,
} from '@simplewebauthn/server';
import { expect, onTestFinished, test, vi } from 'vitest';

import { createSoftAuthenticator } from '@ionaru/passkeys/testing';
import type {
  SoftAuthenticator,
  SoftCredential,
  SoftRegisterOverrides,
} from '@ionaru/passkeys/testing';
import type { AuthenticationResponse, RegistrationResponse } from '@ionaru/passkeys/api';

const origin = 'https://example.com';
const rpId = 'example.com';

const createAuthenticator = (): SoftAuthenticator => createSoftAuthenticator({ origin, rpId });

const createRegistrationOptions = () =>
  generateRegistrationOptions({ rpName: 'Example', rpID: rpId, userName: 'someone' });

const createAuthenticationOptions = () => generateAuthenticationOptions({ rpID: rpId });

const verifyRegistration = (response: RegistrationResponse, expectedChallenge: string) =>
  verifyRegistrationResponse({
    response: { ...response, clientExtensionResults: {} } as RegistrationResponseJSON,
    expectedChallenge,
    expectedOrigin: origin,
    expectedRPID: rpId,
    requireUserVerification: true,
  });

const verifyAuthentication = (
  response: AuthenticationResponse,
  expectedChallenge: string,
  credential: WebAuthnCredential,
) =>
  verifyAuthenticationResponse({
    response: { ...response, clientExtensionResults: {} } as AuthenticationResponseJSON,
    expectedChallenge,
    expectedOrigin: origin,
    expectedRPID: rpId,
    credential,
    requireUserVerification: true,
  });

/** Registers a credential and returns it with what a server would store for it. */
const registerCredential = async (
  authenticator: SoftAuthenticator,
  overrides?: SoftRegisterOverrides,
) => {
  const options = await createRegistrationOptions();
  const { response, credential } = await authenticator.register(options, overrides);
  const verification = await verifyRegistration(response, options.challenge);
  if (!verification.verified) {
    throw new Error('The registration did not verify');
  }
  return { options, response, credential, stored: verification.registrationInfo.credential };
};

/** Signs in and verifies against the stored credential. */
const signIn = async (
  authenticator: SoftAuthenticator,
  credential: SoftCredential,
  stored: WebAuthnCredential,
) => {
  const options = await createAuthenticationOptions();
  const response = await authenticator.authenticate(options, credential);
  return verifyAuthentication(response, options.challenge, stored);
};

const decodeClientData = (clientDataJSON: string): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(base64URLStringToBuffer(clientDataJSON))) as Record<
    string,
    unknown
  >;

test('a default registration verifies and describes the new credential', async () => {
  const { options, response, credential, stored } = await registerCredential(createAuthenticator());

  expect(response.id).toBe(credential.id);
  expect(response.rawId).toBe(credential.id);
  expect(stored.id).toBe(credential.id);
  expect(base64URLStringToBuffer(credential.id).byteLength).toBe(16);
  expect(credential.userHandle).toBe(options.user.id);
  expect(credential.counter).toBe(0);
  expect(response.type).toBe('public-key');
  expect(Object.hasOwn(response.response, 'transports')).toBe(false);
});

test('default sign-ins verify and count the signature counter up from one', async () => {
  const authenticator = createAuthenticator();
  const { credential, stored } = await registerCredential(authenticator);

  const firstOptions = await createAuthenticationOptions();
  const firstResponse = await authenticator.authenticate(firstOptions, credential);
  const first = await verifyAuthentication(firstResponse, firstOptions.challenge, stored);

  expect(first.verified).toBe(true);
  expect(first.authenticationInfo.newCounter).toBe(1);
  expect(credential.counter).toBe(1);
  expect(firstResponse.response.userHandle).toBe(credential.userHandle);

  const second = await signIn(authenticator, credential, { ...stored, counter: 1 });

  expect(second.verified).toBe(true);
  expect(second.authenticationInfo.newCounter).toBe(2);
  expect(credential.counter).toBe(2);
});

test('the given transports appear unchanged in the registration response', async () => {
  const options = await createRegistrationOptions();
  const { response } = await createAuthenticator().register(options, {
    transports: ['internal', 'hybrid'],
  });

  expect(response.response.transports).toEqual(['internal', 'hybrid']);
});

test('a chosen counter is signed and the next default sign-in continues from it', async () => {
  const authenticator = createAuthenticator();
  const { credential, stored } = await registerCredential(authenticator);
  const options = await createAuthenticationOptions();
  const response = await authenticator.authenticate(options, credential, { counter: 5 });
  const chosen = await verifyAuthentication(response, options.challenge, stored);

  expect(chosen.authenticationInfo.newCounter).toBe(5);
  expect(credential.counter).toBe(5);

  const next = await signIn(authenticator, credential, { ...stored, counter: 5 });

  expect(next.verified).toBe(true);
  expect(next.authenticationInfo.newCounter).toBe(6);
  expect(credential.counter).toBe(6);
});

test('a null user handle leaves the property out and the sign-in still verifies', async () => {
  const authenticator = createAuthenticator();
  const { credential, stored } = await registerCredential(authenticator);
  const options = await createAuthenticationOptions();
  const response = await authenticator.authenticate(options, credential, { userHandle: null });

  expect(Object.hasOwn(response.response, 'userHandle')).toBe(false);
  await expect(verifyAuthentication(response, options.challenge, stored)).resolves.toMatchObject({
    verified: true,
  });
});

test('an overridden id changes the response id but not its rawId', async () => {
  const authenticator = createAuthenticator();
  const { credential } = await registerCredential(authenticator);
  const options = await createAuthenticationOptions();
  const originalId = credential.id;
  const response = await authenticator.authenticate(options, credential, { id: 'AAAA' });

  expect(response.id).toBe('AAAA');
  expect(response.rawId).toBe(originalId);
  expect(credential.id).toBe(originalId);
});

test('client data is same origin without a top origin by default', async () => {
  const authenticator = createAuthenticator();
  const { response: registration, credential } = await authenticator.register(
    await createRegistrationOptions(),
  );
  const authentication = await authenticator.authenticate(
    await createAuthenticationOptions(),
    credential,
  );

  for (const clientDataJSON of [
    registration.response.clientDataJSON,
    authentication.response.clientDataJSON,
  ]) {
    const clientData = decodeClientData(clientDataJSON);
    expect(clientData['crossOrigin']).toBe(false);
    expect(Object.hasOwn(clientData, 'topOrigin')).toBe(false);
  }
});

test('signing in with a credential of another authenticator is rejected', async () => {
  const { credential } = await registerCredential(createAuthenticator());
  const options = await createAuthenticationOptions();
  const attempt = createAuthenticator().authenticate(options, credential);

  await expect(attempt).rejects.toBeInstanceOf(Error);
  await expect(attempt).rejects.toThrow('did not create this credential');
});

test('registering with options without a user ID is rejected', async () => {
  const attempt = createAuthenticator().register({ challenge: 'AAAA' });

  await expect(attempt).rejects.toBeInstanceOf(Error);
  await expect(attempt).rejects.toThrow('user.id');
});

test('the signature is strict DER, without leading zero bytes and padded before a set high bit', async () => {
  const authenticator = createAuthenticator();
  const { credential } = await registerCredential(authenticator);
  const options = await createAuthenticationOptions();
  // What WebCrypto returns: two raw integers of 32 bytes each.
  const rawSignature = new Uint8Array(64);
  rawSignature.fill(0x11, 2, 32);
  rawSignature[32] = 0x80;
  rawSignature.fill(0x11, 33);
  const sign = vi.spyOn(crypto.subtle, 'sign').mockResolvedValueOnce(rawSignature.buffer);
  onTestFinished(() => sign.mockRestore());

  const response = await authenticator.authenticate(options, credential);
  const signature = Array.from(
    new Uint8Array(base64URLStringToBuffer(response.response.signature)),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');

  expect(signature).toBe(`3043021e${'11'.repeat(30)}02210080${'11'.repeat(31)}`);
});
