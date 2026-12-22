import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/browser';
import { expectTypeOf, test } from 'vitest';

import type {
  AuthenticationResponse,
  PasskeyErrorTag,
  RegistrationResponse,
} from '@ionaru/passkeys/api';

import type { PasskeyError } from '../server/errors.ts';

test('the browser library responses are assignable to the response types', () => {
  expectTypeOf<RegistrationResponseJSON>().toExtend<RegistrationResponse>();
  expectTypeOf<AuthenticationResponseJSON>().toExtend<AuthenticationResponse>();
});

test('readonly responses without client extension results are assignable to the response types', () => {
  expectTypeOf<{
    readonly id: string;
    readonly rawId: string;
    readonly type: 'public-key';
    readonly response: {
      readonly clientDataJSON: string;
      readonly attestationObject: string;
      readonly transports: readonly string[];
    };
  }>().toExtend<RegistrationResponse>();
  expectTypeOf<{
    readonly id: string;
    readonly rawId: string;
    readonly type: 'public-key';
    readonly response: {
      readonly clientDataJSON: string;
      readonly authenticatorData: string;
      readonly signature: string;
      readonly userHandle: string;
    };
  }>().toExtend<AuthenticationResponse>();
});

test('the tag of a PasskeyError is the literal union of the eight error tags', () => {
  expectTypeOf<PasskeyError['_tag']>().toEqualTypeOf<PasskeyErrorTag>();
  expectTypeOf<PasskeyErrorTag>().toEqualTypeOf<
    | 'PasskeyChallengeInvalid'
    | 'PasskeyChallengeNotOwned'
    | 'PasskeyMissingCredentialId'
    | 'PasskeyCredentialIdTooLong'
    | 'PasskeyVerificationFailed'
    | 'PasskeyUnknownCredential'
    | 'PasskeyNoneRegistered'
    | 'PasskeyAlreadyRegistered'
  >();
});

test('a switch on the tag of a PasskeyError can be exhaustive', () => {
  const describeFailure = (error: PasskeyError): number => {
    switch (error._tag) {
      case 'PasskeyChallengeInvalid':
      case 'PasskeyChallengeNotOwned':
      case 'PasskeyMissingCredentialId':
      case 'PasskeyCredentialIdTooLong':
      case 'PasskeyVerificationFailed':
      case 'PasskeyUnknownCredential':
      case 'PasskeyNoneRegistered':
      case 'PasskeyAlreadyRegistered':
        return error.status;
      default:
        expectTypeOf(error._tag).toBeNever();
        return error.status;
    }
  };

  expectTypeOf(describeFailure).returns.toBeNumber();
});
