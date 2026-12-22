import { expect, test } from 'vitest';

import { assertRelyingPartyConfig } from '@ionaru/passkeys/server';
import type { RelyingPartyConfig } from '@ionaru/passkeys/server';

const baseConfig: RelyingPartyConfig = {
  rpId: 'example.com',
  rpName: 'Example',
  expectedOrigin: 'https://example.com',
};

const validOrigins = [
  'https://example.com',
  'http://localhost:8000',
  'https://example.com:8443',
  'android:apk-key-hash:abc',
];

const invalidOrigins = [
  { description: 'a host without a scheme', origin: 'example.com' },
  { description: 'a trailing slash', origin: 'https://example.com/' },
  { description: 'a trailing slash on localhost', origin: 'http://localhost:8000/' },
  { description: 'a path', origin: 'https://example.com/path' },
  { description: 'an uppercase host', origin: 'https://Example.com' },
  { description: 'the default port', origin: 'https://example.com:443' },
  { description: 'a host and port without a scheme', origin: 'localhost:8000' },
  { description: 'a wildcard', origin: 'https://*.example.com' },
  { description: 'an empty string', origin: '' },
  { description: 'an empty list', origin: [] },
  { description: 'a list with one bad entry', origin: ['https://example.com', 'example.com'] },
];

test.each(['example.com', 'localhost', 'app.example.com'])(
  'the relying party ID "%s" is accepted',
  (rpId) => {
    expect(() => assertRelyingPartyConfig({ ...baseConfig, rpId })).not.toThrow();
  },
);

const originOptions = ['expectedOrigin', 'expectedTopOrigin'] as const;

test.each(
  originOptions.flatMap((option) =>
    [...validOrigins, validOrigins].map((value) => ({ option, value })),
  ),
)('$option accepts $value', ({ option, value }) => {
  expect(() => assertRelyingPartyConfig({ ...baseConfig, [option]: value })).not.toThrow();
});

test.each([
  'https://example.com',
  'example.com:8000',
  'Example.com',
  'example.com/',
  'example.com.',
  '*.example.com',
  '127.0.0.1',
  '[::1]',
  '',
])('the relying party ID "%s" is refused with a TypeError that names rpId', (rpId) => {
  const check = () => assertRelyingPartyConfig({ ...baseConfig, rpId });

  expect(check).toThrow(TypeError);
  expect(check).toThrow('rpId');
});

test.each([
  ...originOptions.flatMap((option) => invalidOrigins.map((invalid) => ({ option, ...invalid }))),
  // The top origin is optional.
  { option: 'expectedOrigin', description: 'undefined', origin: undefined },
])(
  '$option that is $description is refused with a TypeError that names it',
  ({ option, origin }) => {
    const check = () =>
      assertRelyingPartyConfig({ ...baseConfig, [option]: origin as unknown as string });

    expect(check).toThrow(TypeError);
    expect(check).toThrow(option);
  },
);

test.each(['required', 'preferred'] as const)(
  'the user verification "%s" is accepted',
  (userVerification) => {
    expect(() => assertRelyingPartyConfig({ ...baseConfig, userVerification })).not.toThrow();
  },
);

test('the user verification "discouraged" is refused with a TypeError that names userVerification', () => {
  const check = () =>
    assertRelyingPartyConfig({
      ...baseConfig,
      userVerification: 'discouraged' as unknown as 'preferred',
    });

  expect(check).toThrow(TypeError);
  expect(check).toThrow('userVerification');
});
