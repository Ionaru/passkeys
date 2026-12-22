import { assertRelyingPartyConfig, type RelyingPartyConfig } from '@ionaru/passkeys/server';
import { Context, Layer, Schema } from 'effect';

import { PasskeyNameSchema } from '../api/schemas.ts';

/** The settings the ceremonies run with. */
export interface PasskeyConfigShape extends RelyingPartyConfig {
  /** Whether to refuse removing a user's only passkey. Defaults to true, because it can be the only way in. */
  readonly keepLastPasskey?: boolean;
  /** The name of a passkey that is created without one. Defaults to `Passkey`. */
  readonly defaultPasskeyName?: string;
}

const PasskeyConfigBase: Context.ServiceClass<
  PasskeyConfig,
  '@ionaru/effect-passkeys/PasskeyConfig',
  PasskeyConfigShape
> = Context.Service<PasskeyConfig, PasskeyConfigShape>()('@ionaru/effect-passkeys/PasskeyConfig');

/** The host's passkey settings. */
export class PasskeyConfig extends PasskeyConfigBase {
  /**
   * Provides the given settings. Building the layer dies with a `TypeError` when one of them can never work, so a wrong
   * setting stops the server at startup instead of failing every ceremony.
   */
  static readonly layer = (settings: PasskeyConfigShape): Layer.Layer<PasskeyConfig> =>
    Layer.sync(PasskeyConfig)(() => {
      assertRelyingPartyConfig(settings);
      const { defaultPasskeyName } = settings;
      if (defaultPasskeyName !== undefined && !Schema.is(PasskeyNameSchema)(defaultPasskeyName)) {
        throw new TypeError(
          'passkeys: defaultPasskeyName must be 1 to 100 characters and must not be blank',
        );
      }
      return settings;
    });
}
