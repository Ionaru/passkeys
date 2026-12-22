import { Schema } from 'effect';
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from 'effect/http-api';
import { describe, expect, it } from 'vitest';

import {
  PasskeyAlreadyRegistered,
  PasskeyChallengeInvalid,
  PasskeyLastCredential,
  PasskeyUnknownCredential,
  PasskeyVerificationFailed,
} from './errors.ts';

/** The statuses of an endpoint that can fail with the error, without the 204 of its success. */
const errorStatuses = (errorSchema: Schema.Top): string[] => {
  const api = HttpApi.make('errors').add(
    HttpApiGroup.make('errors').add(HttpApiEndpoint.get('fail', '/fail', { error: errorSchema })),
  );
  const responses = OpenApi.fromApi(api).paths['/fail']?.get?.responses ?? {};
  return Object.keys(responses).filter((status) => status !== '204');
};

const errorCases = [
  { name: 'PasskeyChallengeInvalid', errorClass: PasskeyChallengeInvalid, status: '400' },
  { name: 'PasskeyVerificationFailed', errorClass: PasskeyVerificationFailed, status: '401' },
  { name: 'PasskeyUnknownCredential', errorClass: PasskeyUnknownCredential, status: '404' },
  { name: 'PasskeyAlreadyRegistered', errorClass: PasskeyAlreadyRegistered, status: '409' },
  { name: 'PasskeyLastCredential', errorClass: PasskeyLastCredential, status: '409' },
] as const;

describe.each(errorCases)('$name', ({ name, errorClass, status }) => {
  it('has its class name as tag', () => {
    expect(new errorClass()._tag).toBe(name);
  });

  it('encodes to its tag and no other data', () => {
    const schema: Schema.Codec<unknown, unknown> = errorClass;

    expect(Schema.encodeSync(schema)(new errorClass())).toStrictEqual({ _tag: name });
  });

  it(`has the status ${status}`, () => {
    expect(errorStatuses(errorClass)).toStrictEqual([status]);
  });
});
