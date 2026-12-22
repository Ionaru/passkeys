import { assert, describe, it } from '@effect/vitest';
import { Effect, Exit, Result } from 'effect';

import { PasskeyConfig, type PasskeyConfigShape } from './config.ts';

const settings: PasskeyConfigShape = {
  rpId: 'example.com',
  rpName: 'Example',
  expectedOrigin: 'https://example.com',
};

const readConfig = (provided: PasskeyConfigShape) =>
  Effect.gen(function* () {
    return yield* PasskeyConfig;
  }).pipe(Effect.provide(PasskeyConfig.layer(provided)));

describe('PasskeyConfig.layer', () => {
  it.effect('provides the settings', () =>
    Effect.gen(function* () {
      const provided = {
        rpId: 'example.com',
        rpName: 'Example',
        expectedOrigin: ['https://example.com', 'https://app.example.com'],
        expectedTopOrigin: 'https://host.example.org',
        userVerification: 'preferred',
        keepLastPasskey: false,
        defaultPasskeyName: 'a'.repeat(100),
      } as const;

      const config = yield* readConfig(provided);

      assert.deepStrictEqual(
        {
          rpId: config.rpId,
          rpName: config.rpName,
          expectedOrigin: config.expectedOrigin,
          expectedTopOrigin: config.expectedTopOrigin,
          userVerification: config.userVerification,
          keepLastPasskey: config.keepLastPasskey,
          defaultPasskeyName: config.defaultPasskeyName,
        },
        provided,
      );
    }),
  );

  const invalidSettings: ReadonlyArray<{
    readonly reason: string;
    readonly change: Partial<PasskeyConfigShape>;
  }> = [
    { reason: 'an rpId with a scheme', change: { rpId: 'https://example.com' } },
    {
      reason: 'an expectedOrigin with a path',
      change: { expectedOrigin: 'https://example.com/login' },
    },
    { reason: 'an empty origin list', change: { expectedOrigin: [] } },
    {
      reason: 'an unknown userVerification',
      change: { userVerification: 'sometimes' as unknown as 'required' },
    },
    { reason: 'a blank defaultPasskeyName', change: { defaultPasskeyName: '   ' } },
    {
      reason: 'a defaultPasskeyName of 101 characters',
      change: { defaultPasskeyName: 'a'.repeat(101) },
    },
  ];

  for (const { reason, change } of invalidSettings) {
    it.effect(`dies with a TypeError for ${reason}`, () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(readConfig({ ...settings, ...change }));

        assert.instanceOf(Result.getOrThrow(Exit.findDefect(exit)), TypeError);
      }),
    );
  }
});
