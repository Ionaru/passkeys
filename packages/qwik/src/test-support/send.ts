import { mergeHeadersCookies, requestHandler } from '@qwik.dev/router/middleware/request-handler';

export interface SendSettings {
  /** The router's own `Origin` check of requests that change something. On by default. */
  readonly checkOrigin?: boolean;
}

/** The status of the answer when no handler of the app answered. */
export const unansweredStatus: number = 599;

/**
 * Sends a request through Qwik Router's request handler, as a server adapter does. Rejects when a handler fails after
 * the router can no longer answer for it, such as by sending a second response.
 */
export async function send(request: Request, settings: SendSettings = {}): Promise<Response> {
  const run = await requestHandler<Response>(
    {
      mode: 'server',
      url: new URL(request.url),
      locale: undefined,
      platform: {},
      request,
      env: { get: () => undefined },
      getClientConn: () => ({}),
      getWritableStream: (status, headers, cookies, resolve) => {
        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
        resolve(new Response(readable, { status, headers: mergeHeadersCookies(headers, cookies) }));
        return writable;
      },
    },
    {
      render: () => Promise.reject(new Error('No page is rendered in these tests')),
      ...settings,
    },
  );
  if (!run) {
    throw new Error('Qwik Router did not handle the request');
  }
  const response = await run.response;
  // The body is read while the handlers finish, because a write waits for its reader.
  const [body, failure] = await Promise.all([response?.arrayBuffer(), run.completion]);
  if (failure) {
    throw new Error('A request handler failed', { cause: failure });
  }
  if (!response) {
    return new Response('nothing answered', { status: unansweredStatus });
  }
  return new Response(body, { status: response.status, headers: response.headers });
}
