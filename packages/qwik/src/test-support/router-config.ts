import type { RequestHandler } from '@qwik.dev/router/middleware/request-handler';

/** Stands in for the `@qwik-router-config` module that Qwik Router's Vite plugin generates. */
export const serverPlugins: { onRequest: RequestHandler }[] = [];
export const routes: object = {};
export let basePathname: string = '/';
export const cacheModules: boolean = false;

/** Changes the base path of the app. The router reads it again for every request. */
export function setBasePathname(pathname: string): void {
  basePathname = pathname;
}
