import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from '@simplewebauthn/browser';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
  WebAuthnErrorCode,
} from '@simplewebauthn/browser';
import { beforeEach, expect, test, vi } from 'vitest';

import type { AuthenticationOptions, RegistrationOptions } from '../api/mod.ts';
import {
  CeremonyResultTag,
  createPasskey,
  PasskeyFailure,
  passkeysSupported,
  toPasskeyFailure,
  usePasskey,
} from './browser-ceremony.ts';

vi.mock('@simplewebauthn/browser', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/browser')>()),
  browserSupportsWebAuthn: vi.fn<typeof browserSupportsWebAuthn>(),
  startRegistration: vi.fn<typeof startRegistration>(),
  startAuthentication: vi.fn<typeof startAuthentication>(),
}));

const registrationOptions: RegistrationOptions = {
  challenge: 'challenge',
  rp: { name: 'Example' },
  user: { id: 'user-1', name: 'ann', displayName: 'Ann' },
  pubKeyCredParams: [],
};
const authenticationOptions: AuthenticationOptions = { challenge: 'challenge' };

const registrationResponse = { id: 'registered' } as RegistrationResponseJSON;
const authenticationResponse = { id: 'authenticated' } as AuthenticationResponseJSON;

const createWebAuthnError = (
  code: WebAuthnErrorCode,
  causeName: string,
  name?: string,
): WebAuthnError =>
  new WebAuthnError({
    message: 'ceremony failed',
    code,
    cause: new DOMException('ceremony failed', causeName),
    ...(name === undefined ? {} : { name }),
  });

beforeEach(() => {
  vi.mocked(browserSupportsWebAuthn).mockReset().mockReturnValue(true);
  vi.mocked(startRegistration).mockReset();
  vi.mocked(startAuthentication).mockReset();
});

test('PasskeyFailure and CeremonyResultTag hold the documented values', () => {
  expect(PasskeyFailure).toStrictEqual({
    Cancelled: 'cancelled',
    AlreadyRegistered: 'already_registered',
    Unsupported: 'unsupported',
    Misconfigured: 'misconfigured',
    Failed: 'failed',
  });
  expect(CeremonyResultTag).toStrictEqual({ Ok: 'Ok', Failed: 'Failed' });
});

test.each([true, false])('passkeysSupported is %s when the browser library says so', (support) => {
  vi.mocked(browserSupportsWebAuthn).mockReturnValue(support);

  expect(passkeysSupported()).toBe(support);
});

const codeFailures: readonly (readonly [WebAuthnErrorCode, string])[] = [
  ['ERROR_CEREMONY_ABORTED', 'cancelled'],
  ['ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED', 'already_registered'],
  ['ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT', 'unsupported'],
  ['ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT', 'unsupported'],
  ['ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG', 'unsupported'],
  ['ERROR_INVALID_DOMAIN', 'misconfigured'],
  ['ERROR_INVALID_RP_ID', 'misconfigured'],
  ['ERROR_INVALID_USER_ID_LENGTH', 'misconfigured'],
  ['ERROR_MALFORMED_PUBKEYCREDPARAMS', 'misconfigured'],
  ['ERROR_AUTHENTICATOR_GENERAL_ERROR', 'failed'],
];

test.each(codeFailures)('the code %s on a plain object means %s', (code, failure) => {
  expect(toPasskeyFailure({ code })).toBe(failure);
});

test.each(codeFailures)('a WebAuthnError with the code %s means %s', (code, failure) => {
  expect(toPasskeyFailure(createWebAuthnError(code, 'UnknownError'))).toBe(failure);
});

test.each(['NotAllowedError', 'AbortError'])('the name %s alone means cancelled', (name) => {
  expect(toPasskeyFailure(new DOMException('stopped', name))).toBe('cancelled');
  expect(toPasskeyFailure({ name })).toBe('cancelled');
});

test.each(
  ['NotAllowedError', 'AbortError'].flatMap((name) =>
    [...codeFailures.map(([code]) => code), 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY' as const].map(
      (code) => [name, code] as const,
    ),
  ),
)('the name %s wins over the code %s', (name, code) => {
  expect(toPasskeyFailure(createWebAuthnError(code, 'SecurityError', name))).toBe('cancelled');
});

test.each<[string, string]>([
  ['NotAllowedError', 'cancelled'],
  ['SecurityError', 'failed'],
  ['AbortError', 'failed'],
])('a passthrough error with a %s cause means %s', (causeName, failure) => {
  // The explicit name keeps the error's own name from deciding.
  const error = createWebAuthnError('ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY', causeName, 'Error');

  expect(toPasskeyFailure(error)).toBe(failure);
});

test('a passthrough error without a cause means failed', () => {
  expect(toPasskeyFailure({ code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY' })).toBe('failed');
});

test.each<[string, unknown]>([
  ['null', null],
  ['undefined', undefined],
  ['a string', 'NotAllowedError'],
  ['an empty object', {}],
  ['a plain Error', new Error('broken')],
  ['a DOMException with a numeric code', new DOMException('refused', 'SecurityError')],
  ['an object with a numeric code', { code: 18 }],
])('%s means failed', (_description, error) => {
  expect(toPasskeyFailure(error)).toBe('failed');
});

const ceremonies = [
  {
    ceremony: 'createPasskey',
    run: () => createPasskey(registrationOptions),
    browserCall: vi.mocked(startRegistration),
    options: registrationOptions,
    response: registrationResponse,
  },
  {
    ceremony: 'usePasskey',
    run: () => usePasskey(authenticationOptions),
    browserCall: vi.mocked(startAuthentication),
    options: authenticationOptions,
    response: authenticationResponse,
  },
];

test.each(ceremonies)(
  '$ceremony reports unsupported without starting anything',
  async ({ run }) => {
    vi.mocked(browserSupportsWebAuthn).mockReturnValue(false);

    await expect(run()).resolves.toStrictEqual({
      _tag: 'Failed',
      failure: 'unsupported',
      cause: undefined,
    });
    expect(startRegistration).not.toHaveBeenCalled();
    expect(startAuthentication).not.toHaveBeenCalled();
  },
);

test.each(ceremonies)(
  '$ceremony hands the options to the browser once and returns its response',
  async ({ run, browserCall, options, response }) => {
    browserCall.mockResolvedValue(response as never);

    const result = await run();

    expect(browserCall.mock.calls).toStrictEqual([[{ optionsJSON: options }]]);
    expect(result).toStrictEqual({ _tag: 'Ok', response });
    expect(result._tag === 'Ok' && result.response).toBe(response);
  },
);

test.each(
  ceremonies.flatMap((entry) =>
    [
      {
        thrown: createWebAuthnError('ERROR_CEREMONY_ABORTED', 'AbortError'),
        failure: 'cancelled',
      },
      {
        thrown: createWebAuthnError(
          'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED',
          'InvalidStateError',
        ),
        failure: 'already_registered',
      },
      { thrown: new Error('broken'), failure: 'failed' },
      { thrown: 'broken', failure: 'failed' },
    ].map((rejection) => ({ ...entry, ...rejection })),
  ),
)(
  '$ceremony resolves with $failure and the cause when the browser throws $thrown',
  async ({ run, browserCall, thrown, failure }) => {
    browserCall.mockRejectedValue(thrown);

    const result = await run();

    expect(result).toStrictEqual({ _tag: 'Failed', failure, cause: thrown });
    expect(result._tag === 'Failed' && result.cause).toBe(thrown);
  },
);
