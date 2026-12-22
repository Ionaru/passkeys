import { passkeyErrorStatus } from '../api/errors.ts';
import type { PasskeyErrorTag } from '../api/errors.ts';
import { passkeyLimits } from '../api/limits.ts';
import { resolvePaths } from '../shared/endpoints.ts';
import type { PasskeyEndpointConfig, PasskeyErrorBody } from '../shared/endpoints.ts';
import { createPasskeyCeremonies } from './ceremonies.ts';
import type {
  AuthenticationResult,
  PasskeyCeremoniesOptions,
  VerifiedRegistration,
} from './ceremonies.ts';
import { isPasskeyError } from './errors.ts';
import { hasJsonMediaType, readJsonBody } from './json-body.ts';
import { assertOrigins } from './relying-party.ts';
import type { MaybePromise } from './store.ts';

/**
 * Settings of `createPasskeyRoutes`. `HostContext` is whatever the host passes along with a request, such as its session.
 * The hooks receive it unchanged.
 */
export interface PasskeyRoutesOptions<HostContext>
  extends Omit<PasskeyCeremoniesOptions, 'expectedOrigin'>, PasskeyEndpointConfig {
  /**
   * The origin, or origins, a ceremony may run on, such as `https://example.com`. List every one of them: a subdomain
   * and another port are different origins.
   *
   * A function is asked once for every finished ceremony. It must not return what it reads from the `Origin`, `Host` or
   * `X-Forwarded-*` headers or from the request's URL, because the caller controls those: use them at most to choose
   * from a fixed list. Nothing can detect this mistake for you.
   */
  readonly expectedOrigin:
    | string
    | readonly string[]
    | ((request: Request) => MaybePromise<string | readonly string[]>);
  /**
   * The host's rules for usernames. Returns a text for the user, or null when the name is fine. Gets the name that would
   * be registered: without the spaces around it, and at most 256 characters. Nothing else is checked, so refuse control and
   * invisible characters here if names are shown to others.
   *
   * Runs when a registration starts and again when it finishes. When names must be unique, refuse a taken one here: that
   * comes before the prompt, so no unusable passkey stays behind on the device. Someone can take the name in between, so
   * the account's insert must refuse it as well.
   *
   * `context` tells who is asking. Anyone can start a sign-up, also someone who is signed in: they get a second account
   * and `onRegistered` switches their session to it. Return a text to refuse that.
   */
  readonly validateUsername?: (
    username: string,
    context: HostContext,
  ) => MaybePromise<string | null>;
  /** The signed-in user, or null. Only the endpoints that add a passkey ask for it. */
  readonly getSessionUserId: (context: HostContext) => MaybePromise<string | null>;
  /**
   * Creates the account with its first passkey, starts a session and returns the HTTP response.
   *
   * Insert a new account: never look one up by `username`, because the client chose that name and anyone can send it.
   * Store the passkey with a create that never overwrites, in one transaction with the account. When it answers
   * `duplicate`, roll back, start no session and throw `PasskeyAlreadyRegistered`, which is answered with a 409.
   *
   * Give the session a new ID, so that an ID someone planted before is worthless. The response needs a JSON body: the
   * browser client expects `{ userId }`.
   */
  readonly onRegistered: (
    verified: VerifiedRegistration,
    context: HostContext,
  ) => MaybePromise<Response>;
  /**
   * Starts a session for the user and returns the HTTP response. Give the session a new ID, so that an ID someone planted
   * before is worthless. The response needs a JSON body: the browser client expects `{ user }`.
   */
  readonly onAuthenticated: (
    userId: string,
    context: HostContext,
    result: AuthenticationResult,
  ) => MaybePromise<Response>;
  /**
   * Receives the error behind a failed ceremony, whose detail the client never sees: a `PasskeyError`, or whatever the
   * store or a hook threw. Not called for rejected input, a missing session or an error that `rethrow` accepts. Not
   * awaited, and its own failures are ignored. Defaults to `console.error` for server faults, and one `console.warn`
   * line for a refused ceremony that has a cause or whose challenge belongs to another user.
   */
  readonly onError?: (error: unknown, request: Request) => MaybePromise<void>;
  /** Whether to throw this error to the web framework instead of answering it, for errors the framework handles. */
  readonly rethrow?: (error: unknown) => boolean;
}

/** One endpoint for the host's router. `handle` always answers, unless `rethrow` accepts the error. */
export interface PasskeyRoute<HostContext> {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly handle: (request: Request, context: HostContext) => Promise<Response>;
}

type FailureTexts = Readonly<Record<PasskeyErrorTag, string>>;

/**
 * What a client reads for each failure. Fixed texts: an error's own message can describe the server, so it never goes
 * into a response.
 */
const registrationFailureTexts: FailureTexts = {
  PasskeyChallengeInvalid: 'Invalid challenge',
  PasskeyChallengeNotOwned: 'Challenge does not belong to the signed-in user',
  PasskeyMissingCredentialId: 'Missing credential id',
  PasskeyCredentialIdTooLong: 'Credential ID too long',
  PasskeyVerificationFailed: 'Registration verification failed',
  PasskeyUnknownCredential: 'Unknown credential',
  PasskeyNoneRegistered: 'No passkeys registered',
  PasskeyAlreadyRegistered: 'Credential already registered',
};

const authenticationFailureTexts: FailureTexts = {
  ...registrationFailureTexts,
  PasskeyVerificationFailed: 'Auth verification failed',
};

function answer(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

/** Input the client has to correct. Carries the finished response, because it is not a ceremony failure. */
class RejectedInput extends Error {
  readonly response: Response;

  constructor(text: string, status = 400) {
    super(text);
    this.name = 'RejectedInput';
    this.response = answer({ error: text } satisfies PasskeyErrorBody, status);
  }
}

const maximumLoggedCauseCharacters = 300;

/** The cause can quote the client's input, so keep it short and on one line. */
function describeCause(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  return text.slice(0, maximumLoggedCauseCharacters).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ');
}

/** The default `onError`: server faults in full, refused ceremonies in a line. */
function logError(error: unknown): void {
  if (!isPasskeyError(error)) {
    console.error(error);
    return;
  }
  const summary = `passkeys: ${passkeyErrorStatus[error._tag]} ${error._tag}`;
  if (error.cause !== undefined) {
    console.warn(`${summary}: ${describeCause(error.cause)}`);
  } else if (error._tag === 'PasskeyChallengeNotOwned') {
    console.warn(summary);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The fields of a finish request. Refuses everything else than a JSON object of reasonable size. */
async function readFields(request: Request): Promise<Record<string, unknown>> {
  if (!hasJsonMediaType(request)) {
    throw new RejectedInput('Content-Type must be application/json', 415);
  }
  const body = await readJsonBody(request, passkeyLimits.requestBodyBytes);
  if (body.outcome === 'too-large') {
    throw new RejectedInput('Request body too large', 413);
  }
  if (body.outcome === 'invalid' || body.value === null) {
    throw new RejectedInput('Invalid JSON body');
  }
  return isPlainObject(body.value) ? body.value : {};
}

interface FinishFields {
  readonly challengeId: string;
  readonly response: Record<string, unknown>;
}

/** On the wire the browser's response is called `credential`. */
function readFinishFields(fields: Record<string, unknown>): FinishFields | null {
  const { challengeId, credential } = fields;
  return typeof challengeId === 'string' && challengeId !== '' && isPlainObject(credential)
    ? { challengeId, response: credential }
    : null;
}

/**
 * The six passkey endpoints, for the router of any web framework that uses `Request` and `Response`. Mount each one under
 * its `method` and `path`, after whatever fills the context the hooks read. Throws a `TypeError` when a setting can
 * never work.
 */
export function createPasskeyRoutes<HostContext>(
  options: PasskeyRoutesOptions<HostContext>,
): readonly PasskeyRoute<HostContext>[] {
  const paths = resolvePaths(options);
  const ceremonies = createPasskeyCeremonies({
    ...options,
    // With a function, every finish below passes the origin itself. This value only has to be valid and safe.
    expectedOrigin:
      typeof options.expectedOrigin === 'function'
        ? `https://${options.rpId}`
        : options.expectedOrigin,
  });

  const originFor = async (
    request: Request,
  ): Promise<{ readonly expectedOrigin?: string | readonly string[] }> => {
    if (typeof options.expectedOrigin !== 'function') {
      return {};
    }
    const origins = await options.expectedOrigin(request);
    // The ceremonies read `undefined` as "not given" and would accept the placeholder above.
    assertOrigins('expectedOrigin', origins);
    return { expectedOrigin: origins };
  };

  const report = async (error: unknown, request: Request): Promise<void> => {
    try {
      await (options.onError ? options.onError(error, request) : logError(error));
    } catch {
      // A failing reporter must not change the response.
    }
  };

  /** Only a `PasskeyError` tells the client what went wrong. Everything else becomes the same 500. */
  const route = (
    method: PasskeyRoute<HostContext>['method'],
    path: string,
    texts: FailureTexts,
    run: (request: Request, context: HostContext) => MaybePromise<Response>,
  ): PasskeyRoute<HostContext> => ({
    method,
    path,
    handle: async (request, context) => {
      try {
        return await run(request, context);
      } catch (error) {
        if (error instanceof RejectedInput) {
          return error.response;
        }
        if (options.rethrow?.(error)) {
          throw error;
        }
        void report(error, request);
        if (isPasskeyError(error)) {
          const body: PasskeyErrorBody = { _tag: error._tag, error: texts[error._tag] };
          return answer(body, passkeyErrorStatus[error._tag]);
        }
        return answer({ error: 'Internal server error' } satisfies PasskeyErrorBody, 500);
      }
    },
  });

  /** Returns the name to register. The host must judge exactly that one, so the spaces go first. */
  const readUsername = async (input: string, context: HostContext): Promise<string> => {
    const username = input.trim();
    if (username === '') {
      throw new RejectedInput('Username is required');
    }
    if (username.length > passkeyLimits.usernameCharacters) {
      throw new RejectedInput('Username is too long');
    }
    const objection = await options.validateUsername?.(username, context);
    if (objection) {
      throw new RejectedInput(objection);
    }
    return username;
  };

  const requireSessionUserId = async (context: HostContext): Promise<string> => {
    const userId = await options.getSessionUserId(context);
    if (!userId) {
      throw new RejectedInput('Unauthorized', 401);
    }
    return userId;
  };

  return [
    route('GET', paths.register, registrationFailureTexts, async (request, context) => {
      const username = await readUsername(
        new URL(request.url).searchParams.get('username') ?? '',
        context,
      );
      return answer(await ceremonies.beginRegistration({ userId: crypto.randomUUID(), username }));
    }),

    route('POST', paths.register, registrationFailureTexts, async (request, context) => {
      const fields = await readFields(request);
      const finishFields = readFinishFields(fields);
      if (!finishFields || typeof fields['username'] !== 'string') {
        throw new RejectedInput('challengeId, username, and credential are required');
      }
      const username = await readUsername(fields['username'], context);
      const verified = await ceremonies.finishRegistration({
        ...finishFields,
        ...(await originFor(request)),
      });
      if (verified.username !== username) {
        throw new RejectedInput('Username does not match registration');
      }
      return await options.onRegistered(verified, context);
    }),

    route('GET', paths.addPasskey, registrationFailureTexts, async (_request, context) =>
      answer(await ceremonies.beginAddPasskey(await requireSessionUserId(context))),
    ),

    route('POST', paths.addPasskey, registrationFailureTexts, async (request, context) => {
      const userId = await requireSessionUserId(context);
      const finishFields = readFinishFields(await readFields(request));
      if (!finishFields) {
        throw new RejectedInput('challengeId and credential are required');
      }
      const { credentialId } = await ceremonies.finishAddPasskey({
        ...finishFields,
        ...(await originFor(request)),
        userId,
      });
      return answer({ ok: true, credentialId }, 201);
    }),

    route('GET', paths.authenticate, authenticationFailureTexts, async () =>
      answer(await ceremonies.beginAuthentication()),
    ),

    route('POST', paths.authenticate, authenticationFailureTexts, async (request, context) => {
      const finishFields = readFinishFields(await readFields(request));
      if (!finishFields) {
        throw new RejectedInput('challengeId and credential are required');
      }
      const result = await ceremonies.finishAuthentication({
        ...finishFields,
        ...(await originFor(request)),
      });
      return await options.onAuthenticated(result.passkey.userId, context, result);
    }),
  ];
}
