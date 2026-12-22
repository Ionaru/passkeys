import { passkeyAuth } from '@ionaru/qwik-passkeys/server';
import type { PasskeyConfig } from '@ionaru/qwik-passkeys/server';
import { vi } from 'vitest';
import type { MockInstance } from 'vitest';

import {
  createCeremonies,
  createMemoryHost,
} from '../../../core/src/server/test-support/adapter-host.ts';
import type { Ceremonies, MemoryHost } from '../../../core/src/server/test-support/adapter-host.ts';
import { origin } from '../../../core/src/server/test-support/route-client.ts';

import { serverPlugins } from './router-config.ts';
import { send } from './send.ts';
import type { SendSettings } from './send.ts';

/** The request header that stands in for a session cookie. */
const sessionHeader = 'x-session-user';

/** Where the earlier plugin puts the signed-in user in `event.sharedMap`. */
const sessionKey = 'sessionUserId';

/** What `fetch` sends. Without it Qwik answers its own errors with a rendered page. */
const fetchAccept = '*/*';

export function getRequest(path: string, sessionUserId?: string): Request {
  return new Request(`${origin}${path}`, {
    headers: {
      accept: fetchAccept,
      ...(sessionUserId === undefined ? {} : { [sessionHeader]: sessionUserId }),
    },
  });
}

/** The headers of a POST that a browser on the site makes. */
export function postHeaders(sessionUserId?: string): Record<string, string> {
  return {
    accept: fetchAccept,
    origin,
    'content-type': 'application/json',
    ...(sessionUserId === undefined ? {} : { [sessionHeader]: sessionUserId }),
  };
}

export function postRequest(path: string, body: unknown, sessionUserId?: string): Request {
  return new Request(`${origin}${path}`, {
    method: 'POST',
    headers: postHeaders(sessionUserId),
    body: JSON.stringify(body),
  });
}

export interface PasskeyHost extends Ceremonies {
  readonly memory: MemoryHost['memory'];
  /** The requests that reached the plugin after `passkeyAuth`, in order. */
  readonly passedOn: Request[];
  /** Watches every challenge that is stored. */
  readonly saveChallenge: MockInstance;
  readonly send: (request: Request, settings?: SendSettings) => Promise<Response>;
}

export interface EarlierPlugin {
  /** The `Cache-Control` that a plugin before `passkeyAuth` sets on every request. */
  readonly cacheControl?: string;
}

/**
 * An app with three server plugins, over stores in memory: a session plugin, `passkeyAuth`, and one that records what
 * reaches it. It replaces the plugins of the app that was there before.
 */
export function createPasskeyHost(
  settings: Partial<PasskeyConfig> = {},
  earlier: EarlierPlugin = {},
): PasskeyHost {
  const host = createMemoryHost();
  const saveChallenge = vi.spyOn(host.settings.challenges, 'saveChallenge');
  const config: PasskeyConfig = {
    ...host.settings,
    getSessionUserId: (event) =>
      (event.sharedMap.get(sessionKey) as string | null | undefined) ?? null,
    ...settings,
  };

  const passedOn: Request[] = [];
  serverPlugins.length = 0;
  serverPlugins.push(
    {
      onRequest: (event) => {
        event.sharedMap.set(sessionKey, event.request.headers.get(sessionHeader));
        if (earlier.cacheControl !== undefined) {
          event.headers.set('cache-control', earlier.cacheControl);
        }
      },
    },
    { onRequest: passkeyAuth(config) },
    {
      onRequest: (event) => {
        passedOn.push(event.request);
        // Ends the chain without an answer, before the router would render a page.
        throw event.exit();
      },
    },
  );

  return {
    memory: host.memory,
    passedOn,
    saveChallenge,
    send,
    ...createCeremonies({ send, getRequest, postRequest, basePath: settings.basePath }),
  };
}
