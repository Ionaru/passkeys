import { createPasskeyRoutes } from '@ionaru/passkeys/server';
import type { PasskeyRoutesOptions } from '@ionaru/passkeys/server';
import { HttpError } from 'fresh';
import type { App } from 'fresh';

/**
 * Settings of `passkeyAuth`. The hooks receive the state of the request (`context.state`), so your own session
 * middleware decides what they can read.
 */
export type PasskeyConfig<State> = Omit<PasskeyRoutesOptions<State>, 'rethrow'>;

/**
 * Adds the passkey endpoints to a Fresh app. Call it after the middleware that loads the session and before
 * `app.fsRoutes()`. A Fresh `HttpError` that a hook throws goes to Fresh, and to an `app.onError` that was added before
 * this call. Throws a `TypeError` when a setting can never work.
 */
export function passkeyAuth<State>(app: App<State>, config: PasskeyConfig<State>): App<State> {
  const routes = createPasskeyRoutes<State>({
    ...config,
    rethrow: (error) => error instanceof HttpError,
  });
  for (const { method, path, handle } of routes) {
    const register = method === 'GET' ? app.get : app.post;
    register.call(app, path, (context) => handle(context.req, context.state));
  }
  return app;
}
