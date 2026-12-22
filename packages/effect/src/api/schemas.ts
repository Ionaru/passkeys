import {
  type AuthenticationOptions,
  type AuthenticationResponse,
  type PasskeyChallenge,
  passkeyLimits,
  type RegistrationOptions,
  type RegistrationResponse,
} from '@ionaru/passkeys/api';
import { Schema } from 'effect';

/** Room for 1024 bytes, one more than WebAuthn allows, so that a slightly too long ID fails as a verification. */
export const credentialIdCharacters: number = 1366;

const challengeIdCharacters = 512;
const transportCharacters = 32;
const maximumTransports = 8;
const passkeyNameCharacters = 100;

const base64UrlPattern = /^[A-Za-z0-9_-]+$/;

const unpairedSurrogatePattern =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** A non-empty base64url string without padding. */
const base64UrlSchema = (maximumCharacters: number): Schema.String =>
  Schema.String.check(
    Schema.makeFilter(
      (value: string) => value.length <= maximumCharacters && base64UrlPattern.test(value),
    ),
  );

export const challengeIdSchema: Schema.String = base64UrlSchema(challengeIdCharacters);

export const credentialIdSchema: Schema.String = base64UrlSchema(credentialIdCharacters);

/** The browser's answer to a registration. Unknown keys are dropped when decoding. */
export const RegistrationResponseSchema: Schema.Codec<RegistrationResponse> = Schema.Struct({
  id: credentialIdSchema,
  rawId: credentialIdSchema,
  type: Schema.Literal('public-key'),
  response: Schema.Struct({
    clientDataJSON: base64UrlSchema(passkeyLimits.clientDataCharacters),
    attestationObject: base64UrlSchema(passkeyLimits.attestationObjectCharacters),
    transports: Schema.optionalKey(
      Schema.Array(
        Schema.String.check(
          Schema.makeFilter((value: string) => value.length <= transportCharacters),
        ),
      ).check(
        Schema.makeFilter((value: ReadonlyArray<string>) => value.length <= maximumTransports),
      ),
    ),
  }),
}).annotate({ identifier: 'RegistrationResponse' });

/** The browser's answer to a sign-in. Unknown keys are dropped when decoding. */
export const AuthenticationResponseSchema: Schema.Codec<AuthenticationResponse> = Schema.Struct({
  id: credentialIdSchema,
  rawId: credentialIdSchema,
  type: Schema.Literal('public-key'),
  response: Schema.Struct({
    clientDataJSON: base64UrlSchema(passkeyLimits.clientDataCharacters),
    authenticatorData: base64UrlSchema(passkeyLimits.authenticatorDataCharacters),
    signature: base64UrlSchema(passkeyLimits.signatureCharacters),
    userHandle: Schema.optionalKey(base64UrlSchema(passkeyLimits.userHandleCharacters)),
  }),
}).annotate({ identifier: 'AuthenticationResponse' });

/**
 * The options pass through as they are. `Schema.Any` does that at runtime: `Schema.Unknown`, `Schema.Json` and
 * `Schema.Record` refuse to encode keys whose value is undefined, which the WebAuthn library produces.
 */
const challengeSchema = <Options>(identifier: string): Schema.Codec<PasskeyChallenge<Options>> =>
  Schema.Struct({
    challengeId: challengeIdSchema,
    options: Schema.Any as unknown as Schema.Codec<Options>,
  }).annotate({ identifier });

/** What the browser needs to create a passkey. */
export const RegistrationChallengeSchema: Schema.Codec<RegistrationChallenge> =
  challengeSchema('RegistrationChallenge');

/** What the browser needs to create a passkey, and the ID to send back with its response. */
export type RegistrationChallenge = PasskeyChallenge<RegistrationOptions>;

/** What the browser needs to sign in. */
export const AuthenticationChallengeSchema: Schema.Codec<AuthenticationChallenge> =
  challengeSchema('AuthenticationChallenge');

/** What the browser needs to sign in, and the ID to send back with its response. */
export type AuthenticationChallenge = PasskeyChallenge<AuthenticationOptions>;

/** A passkey's name: at most 100 characters, not blank, without NUL characters and unpaired surrogates. */
export const PasskeyNameSchema: Schema.String = Schema.String.check(
  Schema.makeFilter(
    (value: string) =>
      value.length <= passkeyNameCharacters &&
      value.trim() !== '' &&
      !value.includes('\u0000') &&
      !unpairedSurrogatePattern.test(value),
  ),
);

/**
 * A passkey as its owner sees it. Moments are epoch milliseconds. `name` is any text: a host can have stored names under
 * other rules, and one of those must not make the whole list fail. It has no identifier on purpose: the 201 status
 * annotation would copy a named schema into the OpenAPI document as `Passkey_1`.
 */
export const PasskeySchema: Schema.Struct<{
  readonly credentialId: Schema.String;
  readonly name: Schema.String;
  readonly createdAt: Schema.Int;
  readonly lastUsedAt: Schema.NullOr<Schema.Int>;
  readonly backedUp: Schema.Boolean;
}> = Schema.Struct({
  credentialId: credentialIdSchema,
  name: Schema.String,
  createdAt: Schema.Int,
  lastUsedAt: Schema.NullOr(Schema.Int),
  backedUp: Schema.Boolean,
});

/** A passkey as its owner sees it. */
export type Passkey = typeof PasskeySchema.Type;
