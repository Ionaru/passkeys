import { App } from 'fresh';

import { passkeyAuth } from '@ionaru/fresh-passkeys/server';
import type { PasskeyConfig } from '@ionaru/fresh-passkeys/server';

import {
  createCeremonies,
  createMemoryHost,
} from '../../../core/src/server/test-support/adapter-host.ts';
import type { Ceremonies, MemoryHost } from '../../../core/src/server/test-support/adapter-host.ts';
import { origin } from '../../../core/src/server/test-support/route-client.ts';

/** The request header that stands in for a session cookie. */
const sessionHeader = 'x-session-user';

/** What the middleware of the test app puts in the state. */
export interface AppState {
  sessionUserId: string | null;
}

export function getRequest(path: string, sessionUserId?: string): Request {
  return new Request(new URL(path, origin), {
    headers: sessionUserId === undefined ? {} : { [sessionHeader]: sessionUserId },
  });
}

export function postRequest(path: string, body: unknown, sessionUserId?: string): Request {
  return new Request(new URL(path, origin), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(sessionUserId === undefined ? {} : { [sessionHeader]: sessionUserId }),
    },
    body: JSON.stringify(body),
  });
}

export interface PasskeyApp extends Ceremonies {
  readonly app: App<AppState>;
  /** What `passkeyAuth` returned. */
  readonly returned: App<AppState>;
  readonly memory: MemoryHost['memory'];
  readonly send: (request: Request) => Promise<Response>;
}

export interface OtherRoutes {
  /** Adds routes to the app before `passkeyAuth`. */
  readonly before?: (app: App<AppState>) => void;
  /** Adds routes to the app after `passkeyAuth`. */
  readonly after?: (app: App<AppState>) => void;
}

/** A real Fresh app with a session middleware and `passkeyAuth`, over stores in memory. */
export function createPasskeyApp(
  settings: Partial<PasskeyConfig<AppState>> = {},
  otherRoutes: OtherRoutes = {},
): PasskeyApp {
  const host = createMemoryHost();
  const app = new App<AppState>();
  app.use((context) => {
    context.state.sessionUserId = context.req.headers.get(sessionHeader);
    return context.next();
  });
  otherRoutes.before?.(app);
  const returned = passkeyAuth(app, {
    ...host.settings,
    getSessionUserId: (state) => state.sessionUserId,
    ...settings,
  });
  otherRoutes.after?.(app);

  const handler = app.handler();
  const send = (request: Request): Promise<Response> => handler(request);

  return {
    app,
    returned,
    memory: host.memory,
    send,
    ...createCeremonies({ send, getRequest, postRequest }),
  };
}
