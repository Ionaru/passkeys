/** Whether a passkey has to verify the user, for example with a fingerprint or a PIN. */
export type UserVerification = 'required' | 'preferred';

/** The site that passkeys are created for and used on. */
export interface RelyingPartyConfig {
  /**
   * The bare host name passkeys are scoped to, such as `example.com`. Changing it orphans every registered passkey. Use
   * `localhost` in development: browsers refuse IP addresses.
   */
  readonly rpId: string;
  /** The name of the site, which some authenticators show. */
  readonly rpName: string;
  /**
   * The origin, or origins, a ceremony may run on, such as `https://example.com`. List every one of them: a subdomain
   * and another port are different origins.
   */
  readonly expectedOrigin: string | readonly string[];
  /**
   * The origins of other sites that may show this site in an iframe and run ceremonies there. Without it, a ceremony in a
   * cross-origin iframe is refused. Safari does not report the outer site, so there any site passes once this is set:
   * use the `frame-ancestors` directive of a Content Security Policy as well.
   */
  readonly expectedTopOrigin?: string | readonly string[];
  /**
   * `required` (the default) refuses a passkey that did not verify the user. `preferred` accepts it, so a stolen device
   * is enough to sign in: check `userVerified` in the result and ask for a second factor when it is false.
   */
  readonly userVerification?: UserVerification;
}

/** An entry like `localhost:8000`, which parses as a URL with that scheme. */
const hostAndPortPattern = /^[^:/]+:\d+(?:\/|$)/;

/**
 * Whether a browser or app can report this exact string as its origin. Web origins must be in serialized form; native
 * apps use other schemes, such as `android:apk-key-hash:...`, which are compared as they are. A wildcard parses as a
 * host name, but would never match.
 */
function isOrigin(entry: unknown): boolean {
  if (typeof entry !== 'string' || !URL.canParse(entry)) {
    return false;
  }
  if (hostAndPortPattern.test(entry) || entry.includes('*')) {
    return false;
  }
  const { protocol, origin } = new URL(entry);
  return (protocol !== 'http:' && protocol !== 'https:') || origin === entry;
}

/** `127.0.0.1` or `[::1]`. Browsers run no ceremonies on those. */
const addressPattern = /^(?:\[.*\]|[\d.]+)$/;

function isBareHostName(rpId: unknown): boolean {
  if (typeof rpId !== 'string' || rpId.endsWith('.') || rpId.includes('*')) {
    return false;
  }
  if (addressPattern.test(rpId)) {
    return false;
  }
  const url = `https://${rpId}`;
  return URL.canParse(url) && new URL(url).hostname === rpId;
}

/** Throws a `TypeError` unless `value` is an origin or a list of at least one origin. */
export function assertOrigins(option: string, value: string | readonly string[]): void {
  const entries: readonly unknown[] = Array.isArray(value) ? value : [value];
  if (entries.length === 0) {
    throw new TypeError(`passkeys: ${option} must not be empty`);
  }
  for (const entry of entries) {
    if (!isOrigin(entry)) {
      throw new TypeError(
        `passkeys: ${option} must be an origin such as "https://example.com", got "${String(entry)}"`,
      );
    }
  }
}

/**
 * Throws a `TypeError` when a setting can never work. A wrong `rpId` or origin fails every ceremony without saying why,
 * so check the settings at startup.
 */
export function assertRelyingPartyConfig(config: RelyingPartyConfig): void {
  if (!isBareHostName(config.rpId)) {
    throw new TypeError(
      `passkeys: rpId must be a bare lower-case host name such as "example.com", got "${config.rpId}"`,
    );
  }
  assertOrigins('expectedOrigin', config.expectedOrigin);
  if (config.expectedTopOrigin !== undefined) {
    assertOrigins('expectedTopOrigin', config.expectedTopOrigin);
  }
  const { userVerification } = config;
  if (
    userVerification !== undefined &&
    userVerification !== 'required' &&
    userVerification !== 'preferred'
  ) {
    throw new TypeError(
      `passkeys: userVerification must be "required" or "preferred", got "${String(userVerification)}"`,
    );
  }
}
