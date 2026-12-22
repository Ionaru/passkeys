import { createPasskeyRoutes } from '@ionaru/passkeys/server';
import type { PasskeyRoutesOptions } from '@ionaru/passkeys/server';
import { AbortMessage, ServerError } from '@qwik.dev/router/middleware/request-handler';
import type {
  RequestEventCommon,
  RequestHandler,
} from '@qwik.dev/router/middleware/request-handler';

/**
 * Settings of `passkeyAuth`. The hooks receive Qwik Router's event of the request, so they can read what an earlier
 * plugin put in `event.sharedMap`.
 *
 * Do everything that can fail before you set the session cookie: a cookie that a hook sets on `event.cookie` is sent even
 * when the hook then throws.
 */
export type PasskeyConfig = Omit<PasskeyRoutesOptions<RequestEventCommon>, 'rethrow'>;

/**
 * The passkey endpoints of a Qwik Router app. Export the result as `onRequest` from a server plugin file, such as
 * `src/routes/plugin@passkeys.ts`. Plugins run in the order of their file names, so the one that loads the session must
 * sort before it.
 *
 * What a hook throws with `event.redirect` or `event.error` goes to Qwik Router, which answers it as anywhere else. Throws
 * a `TypeError` when a setting can never work.
 */
export function passkeyAuth(config: PasskeyConfig): RequestHandler {
  const routes = createPasskeyRoutes<RequestEventCommon>({
    ...config,
    rethrow: (error) => error instanceof AbortMessage || error instanceof ServerError,
  });
  const handlers = new Map(routes.map(({ method, path, handle }) => [`${method} ${path}`, handle]));
  return async (event) => {
    // Not `event.pathname`: for its own data requests Qwik Router takes that from the `X-Qwik-fullpath` header, so a
    // caller could reach an endpoint through another URL, past a limit that a proxy sets on the endpoint's path.
    const { pathname } = new URL(event.request.url);
    const handle = handlers.get(`${event.method} ${pathname}`);
    if (!handle) {
      return;
    }
    const response = await handle(event.request, event);
    // A hook that answered through the event and then failed has sent its response already.
    if (!event.headersSent) {
      event.send(response);
    }
  };
}
