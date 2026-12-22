/**
 * Deno has no alias for `@qwik-router-config`, so this hands the config to the router, as the generated module does.
 * It is here, and not in the Deno test, so that the router resolves to the same copy as the adapter's.
 */
import * as qwikRouter from '@qwik.dev/router';

import * as routerConfig from './router-config.ts';

// The router exports it, but leaves it out of its types.
const { _setRouterConfig } = qwikRouter as unknown as {
  readonly _setRouterConfig: (config: object) => void;
};

_setRouterConfig(routerConfig);
