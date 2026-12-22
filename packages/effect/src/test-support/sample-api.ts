// A host's API. The types are written out, as in a host that uses `isolatedDeclarations` too.
import { type Cause, Context, Schema } from 'effect';
import { HttpApi, HttpApiError, HttpApiMiddleware, HttpApiSecurity } from 'effect/http-api';

import { makePasskeyGroup } from '../api/group.ts';
import type { PasskeyGroup } from '../api/group.ts';

interface SampleUserShape {
  readonly userId: string;
}

const SampleUserBase: Context.ServiceClass<SampleUser, 'test-support/SampleUser', SampleUserShape> =
  Context.Service<SampleUser, SampleUserShape>()('test-support/SampleUser');

/** The signed-in user, provided by `SampleSession`. */
export class SampleUser extends SampleUserBase {}

const SampleSessionBase: HttpApiMiddleware.ServiceClass<
  SampleSession,
  'test-support/SampleSession',
  {
    requires: never;
    provides: SampleUser;
    error: typeof HttpApiError.Unauthorized;
    clientError: never;
    requiredForClient: false;
    security: { readonly session: HttpApiSecurity.ApiKey };
  }
> = HttpApiMiddleware.Service<SampleSession, { provides: SampleUser }>()(
  'test-support/SampleSession',
  {
    error: HttpApiError.Unauthorized,
    security: { session: HttpApiSecurity.apiKey({ key: 'session', in: 'cookie' }) },
  },
);

/** The host's session middleware: a cookie named `session`. */
export class SampleSession extends SampleSessionBase {}

const SampleGoneBase: Schema.Class<
  SampleGone,
  Schema.TaggedStruct<'SampleGone', Record<never, never>>,
  Cause.YieldableError
> = Schema.TaggedError<SampleGone>()('SampleGone', {}, { httpApiStatus: 410 });

/** An error of the host. */
export class SampleGone extends SampleGoneBase {}

type SamplePasskeysGroup = PasskeyGroup<
  'passkeys',
  SampleSession,
  {
    readonly prefix: '/v1/auth';
    readonly registerBegin: { readonly username: Schema.String };
    readonly registerBeginErrors: readonly [typeof SampleGone];
    readonly registerFinish: { readonly newsletter: Schema.Boolean };
    readonly registerFinishSuccess: Schema.Struct<{ readonly userId: Schema.String }>;
    readonly authenticateFinishSuccess: Schema.Struct<{ readonly userId: Schema.String }>;
  }
>;

export const SamplePasskeys: SamplePasskeysGroup = makePasskeyGroup('passkeys', SampleSession, {
  prefix: '/v1/auth',
  registerBegin: { username: Schema.String },
  registerBeginErrors: [SampleGone],
  registerFinish: { newsletter: Schema.Boolean },
  registerFinishSuccess: Schema.Struct({ userId: Schema.String }),
  authenticateFinishSuccess: Schema.Struct({ userId: Schema.String }),
});

export const SampleApi: HttpApi.HttpApi<'sample', SamplePasskeysGroup> =
  HttpApi.make('sample').add(SamplePasskeys);
