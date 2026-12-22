import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';

/** What the browser needs to create a passkey, as JSON. */
export type RegistrationOptions = PublicKeyCredentialCreationOptionsJSON;

/** What the browser needs to sign in with a passkey, as JSON. */
export type AuthenticationOptions = PublicKeyCredentialRequestOptionsJSON;

/** A started ceremony: the options for the browser, and the ID to send back with its response. */
export interface PasskeyChallenge<Options> {
  readonly challengeId: string;
  readonly options: Options;
}

/** The browser's answer to a registration, as JSON. Only the fields the server reads; binary values are base64url. */
export interface RegistrationResponse {
  readonly id: string;
  readonly rawId: string;
  readonly type: 'public-key';
  readonly response: {
    readonly clientDataJSON: string;
    readonly attestationObject: string;
    readonly transports?: readonly string[];
  };
}

/** The browser's answer to a sign-in, as JSON. Only the fields the server reads; binary values are base64url. */
export interface AuthenticationResponse {
  readonly id: string;
  readonly rawId: string;
  readonly type: 'public-key';
  readonly response: {
    readonly clientDataJSON: string;
    readonly authenticatorData: string;
    readonly signature: string;
    readonly userHandle?: string;
  };
}
