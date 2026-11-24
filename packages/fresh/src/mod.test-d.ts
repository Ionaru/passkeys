import type { Middleware } from 'fresh';
import { expectTypeOf, test } from 'vitest';

import type { PasskeysMiddleware } from '@ionaru/fresh-passkeys';

test('PasskeysMiddleware equals the Fresh Middleware type', () => {
  expectTypeOf<PasskeysMiddleware<{ user: string }>>().toEqualTypeOf<
    Middleware<{ user: string }>
  >();
});
