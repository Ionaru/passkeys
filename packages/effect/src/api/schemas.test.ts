import { Option, Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import {
  type AuthenticationChallenge,
  AuthenticationChallengeSchema,
  AuthenticationResponseSchema,
  PasskeyNameSchema,
  type RegistrationChallenge,
  RegistrationChallengeSchema,
  RegistrationResponseSchema,
} from './schemas.ts';

const registration = {
  id: 'abc-_123',
  rawId: 'abc-_123',
  type: 'public-key',
  response: { clientDataJSON: 'Y2xpZW50', attestationObject: 'YXR0ZXN0' },
} as const;

const authentication = {
  id: 'abc-_123',
  rawId: 'abc-_123',
  type: 'public-key',
  response: { clientDataJSON: 'Y2xpZW50', authenticatorData: 'YXV0aA', signature: 'c2ln' },
} as const;

const decodeRegistration = Schema.decodeUnknownOption(RegistrationResponseSchema);

const decodeAuthentication = Schema.decodeUnknownOption(AuthenticationResponseSchema);

const decodeName = Schema.decodeUnknownOption(PasskeyNameSchema);

const withTransports = (transports: readonly string[]) => ({
  ...registration,
  response: { ...registration.response, transports },
});

describe('RegistrationResponseSchema', () => {
  it('decodes a complete response', () => {
    const complete = withTransports(['internal', 'hybrid']);

    expect(decodeRegistration(complete)).toStrictEqual(Option.some(complete));
  });

  it.each([{ clientExtensionResults: {} }, { authenticatorAttachment: 'something-new' }])(
    'drops the unread key in %o',
    (unread) => {
      expect(decodeRegistration({ ...registration, ...unread })).toStrictEqual(
        Option.some(registration),
      );
    },
  );

  it('refuses a type other than public-key', () => {
    expect(decodeRegistration({ ...registration, type: 'password' })).toStrictEqual(Option.none());
  });

  it.each([
    { field: 'id', value: 'ab+c' },
    { field: 'id', value: 'abc=' },
    { field: 'rawId', value: 'ab+c' },
    { field: 'rawId', value: 'abc=' },
    { field: 'id', value: '' },
    { field: 'rawId', value: '' },
  ])('refuses the $field "$value"', ({ field, value }) => {
    expect(decodeRegistration({ ...registration, [field]: value })).toStrictEqual(Option.none());
  });

  it('refuses a missing clientDataJSON', () => {
    expect(
      decodeRegistration({ ...registration, response: { attestationObject: 'YXR0ZXN0' } }),
    ).toStrictEqual(Option.none());
  });

  it.each(['id', 'rawId'])('accepts an %s of 1366 characters', (field) => {
    const longest = { ...registration, [field]: 'a'.repeat(1366) };

    expect(decodeRegistration(longest)).toStrictEqual(Option.some(longest));
  });

  it.each(['id', 'rawId'])('refuses an %s of 1367 characters', (field) => {
    expect(decodeRegistration({ ...registration, [field]: 'a'.repeat(1367) })).toStrictEqual(
      Option.none(),
    );
  });

  it('accepts 8 transports', () => {
    const eight = withTransports(Array.from({ length: 8 }, () => 'usb'));

    expect(decodeRegistration(eight)).toStrictEqual(Option.some(eight));
  });

  it('refuses 9 transports', () => {
    const nine = withTransports(Array.from({ length: 9 }, () => 'usb'));

    expect(decodeRegistration(nine)).toStrictEqual(Option.none());
  });

  it('accepts a transport of 32 characters', () => {
    const longest = withTransports(['a'.repeat(32)]);

    expect(decodeRegistration(longest)).toStrictEqual(Option.some(longest));
  });

  it('refuses a transport of 33 characters', () => {
    expect(decodeRegistration(withTransports(['a'.repeat(33)]))).toStrictEqual(Option.none());
  });

  it('decodes an unknown transport name', () => {
    const unknown = withTransports(['carrier-pigeon']);

    expect(decodeRegistration(unknown)).toStrictEqual(Option.some(unknown));
  });
});

describe('AuthenticationResponseSchema', () => {
  const withUserHandle = (userHandle: string) => ({
    ...authentication,
    response: { ...authentication.response, userHandle },
  });

  it('decodes a response without userHandle', () => {
    expect(decodeAuthentication(authentication)).toStrictEqual(Option.some(authentication));
  });

  it('drops an unknown authenticatorAttachment', () => {
    expect(
      decodeAuthentication({ ...authentication, authenticatorAttachment: 'something-new' }),
    ).toStrictEqual(Option.some(authentication));
  });

  it('decodes a response with userHandle', () => {
    const response = withUserHandle('dXNlcg');

    expect(decodeAuthentication(response)).toStrictEqual(Option.some(response));
  });

  it('accepts a userHandle of 128 characters', () => {
    const response = withUserHandle('a'.repeat(128));

    expect(decodeAuthentication(response)).toStrictEqual(Option.some(response));
  });

  it('refuses a userHandle of 129 characters', () => {
    expect(decodeAuthentication(withUserHandle('a'.repeat(129)))).toStrictEqual(Option.none());
  });
});

describe('PasskeyNameSchema', () => {
  it('accepts 100 characters', () => {
    expect(decodeName('a'.repeat(100))).toStrictEqual(Option.some('a'.repeat(100)));
  });

  it('refuses 101 characters', () => {
    expect(decodeName('a'.repeat(101))).toStrictEqual(Option.none());
  });

  it.each([
    { reason: 'an empty name', name: '' },
    { reason: 'only white space', name: ' \t\n ' },
    { reason: 'a NUL character', name: 'a\u0000b' },
    { reason: 'an unpaired high surrogate', name: 'a\uD800b' },
    { reason: 'an unpaired low surrogate', name: 'a\uDC00b' },
  ])('refuses $reason', ({ name }) => {
    expect(decodeName(name)).toStrictEqual(Option.none());
  });

  it('accepts a valid surrogate pair', () => {
    expect(decodeName('a\u{1F600}')).toStrictEqual(Option.some('a\u{1F600}'));
  });
});

const challengeId = '0b6f6f0e-7a51-4c3f-9d2a-3f1f6a2b9c10';

describe('RegistrationChallengeSchema', () => {
  it('encodes to JSON without the option keys that are undefined, also nested ones', () => {
    const challenge: RegistrationChallenge = {
      challengeId,
      options: {
        rp: { id: 'example.com', name: 'Example' },
        user: { id: 'dXNlcg', name: 'ann', displayName: 'ann' },
        challenge: 'Y2hhbGxlbmdl',
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        timeout: undefined,
        excludeCredentials: [{ id: 'abc', type: 'public-key', transports: undefined }],
        authenticatorSelection: {
          residentKey: 'required',
          userVerification: 'required',
          authenticatorAttachment: undefined,
        },
        extensions: undefined,
      },
    };

    const encoded = Schema.encodeSync(Schema.toCodecJson(RegistrationChallengeSchema))(challenge);

    expect(JSON.parse(JSON.stringify(encoded))).toStrictEqual({
      challengeId,
      options: {
        rp: { id: 'example.com', name: 'Example' },
        user: { id: 'dXNlcg', name: 'ann', displayName: 'ann' },
        challenge: 'Y2hhbGxlbmdl',
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        excludeCredentials: [{ id: 'abc', type: 'public-key' }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      },
    });
  });
});

describe('AuthenticationChallengeSchema', () => {
  it('encodes to JSON without the option keys that are undefined, also nested ones', () => {
    const challenge: AuthenticationChallenge = {
      challengeId,
      options: {
        challenge: 'Y2hhbGxlbmdl',
        rpId: 'example.com',
        userVerification: 'required',
        allowCredentials: undefined,
        extensions: { appid: undefined },
      },
    };

    const encoded = Schema.encodeSync(Schema.toCodecJson(AuthenticationChallengeSchema))(challenge);

    expect(JSON.parse(JSON.stringify(encoded))).toStrictEqual({
      challengeId,
      options: {
        challenge: 'Y2hhbGxlbmdl',
        rpId: 'example.com',
        userVerification: 'required',
        extensions: {},
      },
    });
  });
});
