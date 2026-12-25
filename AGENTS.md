# AGENTS.md

pnpm monorepo of WebAuthn passkey libraries (TypeScript 7, Vitest, oxlint/oxfmt, Changesets), published to JSR
with `deno publish`: `packages/core` (`@ionaru/passkeys`), `packages/effect` (`@ionaru/effect-passkeys`),
`packages/fresh` (`@ionaru/fresh-passkeys`), `packages/qwik` (`@ionaru/qwik-passkeys`).

## Naming

- No single-letter names for variables, parameters, functions, or any other identifier.
- No abbreviated or shortened words. Spell names out in full.
  - Use `error`, not `e` or `err`.
  - Use `message`, not `msg`.
  - Use `request`, not `req`; `response`, not `res`.
- Apply the same rules to type parameters (generics): use `Type`, `Element`, `Key`, etc., not `T`, `E`, `K`.
- Constants are camelCase and name their unit: `challengeTimeToLiveMilliseconds`.
- Lint (`id-length`) only catches single letters. The rest is up to you.

## Commands

- `pnpm check`: format check, lint and typecheck. Run before considering work done.
- `pnpm fix`: format and apply lint fixes.
- `pnpm test`: unit, type (`*.test-d.ts`) and browser tests. `pnpm test:unit` skips the browsers.
- `pnpm test:deno`: Deno smoke test in `runtime-tests/`. Needs `--allow-env`, because Fresh reads the environment while
  it loads.
- `pnpm publish:dry-run`: `deno publish --dry-run` for every package.
- `pnpm changeset`: add a changeset for a user-facing change.
- `pnpm sync`: copy name, version, license and exports from each `package.json` into its `deno.json`. `pnpm sync:check` only checks (part of `pnpm check`).

## Architecture

- `core` uses Web APIs only: no Node globals (`process`, `Buffer`), enforced by lint.
- `core` has four entry points and no `.` export. Lint enforces what each may import:
  - `./api`: types and constants shared by browsers and servers. Imports nothing but types from
    `@simplewebauthn/browser`.
  - `./client`: ships to browsers. Imports `./api` and `@simplewebauthn/browser`, never server code.
  - `./server`: imports `./api` and `@simplewebauthn/server`.
  - `./testing`: the software authenticator. Imports `./api` and `@simplewebauthn/browser`, not the server library.
- `core/src/shared/` holds internal code that both `./client` and `./server` use. It is no entry point.
- `core`'s server has two layers: `verification.ts` and `checkChallenge` know no storage or clock (the Effect adapter
  builds on those), and `ceremonies.ts` and `routes.ts` add storage and HTTP.
- An error's own message never reaches a client. `errors.ts` has the fixed text for every tag.
- `fresh` only mounts core's routes on a Fresh app and re-exports what a host needs. Behaviour belongs in core. Its
  `./client` may only re-export `@ionaru/passkeys/client` (lint).
- `qwik` does the same for Qwik Router v2 (`@qwik.dev/*`, not Qwik 1), as an `onRequest` handler for a plugin file. It has no
  `$` code: Qwik's optimizer skips a plain `.js` file of a package without an error. Code with a `$` would need a
  `*.qwik.ts` file and `@qwik.dev/core` in `dependencies`.
- `effect` builds on core's verification layer only, with its own storage port, unit of work and eight `HttpApi` endpoints.
  - Services, tagged errors and schemas are a base constant with a written-out type and a class that extends it, because
    of `isolatedDeclarations`. `src/test-support/sample-api.ts` shows it for middleware and groups.
  - Run a function of core through `attempt` (`src/server/attempt.ts`): it turns a `PasskeyError` into the package's own error, logs
    the reason, and makes everything else a defect.
  - Effect reads a body without a `Content-Type` as JSON, so every handler with a payload goes through `withContentType`.
  - `effect/http-api` is unstable. `compatibility.yaml` tests a new Effect release. When it passes, update the tested versions in the
    README.
- Adapters (`effect`, `fresh`, `qwik`) depend on core through `"@ionaru/passkeys": "workspace:*"`.
- Source is `.ts` with `.ts` import extensions. Exports point at `./src/*.ts`; there is no build step.
- Everything exported has an explicit type (`isolatedDeclarations`).

## Tests

- Unit tests: `packages/*/src/**/*.test.ts` (Node). Type tests: `*.test-d.ts`. Browser tests:
  `*.browser.test.ts` (chromium, firefox, webkit via Playwright).
- `packages/core/src/end-to-end.browser.test.ts` runs the real client and routes against virtual authenticators:
  Playwright's `Credentials` in every browser, and Chromium's own (DevTools protocol) in Chromium. Playwright's replaces
  `navigator.credentials` with a script that always verifies the user and does not check the relying party ID, so test
  the browser's own rules with Chromium's.
- Test helpers and fixtures go in a `test-support/` directory below `src/`. It is never published, and
  `deno publish` fails when published code imports from it.
- What core does is tested in core only. Tests of an adapter cover what the adapter adds: for `effect` the order of its steps, its
  errors and log, the unit of work and Effect's clock, not each reason why a response does not verify.
- Tests of `fresh` run a real Fresh `App` in their own Vitest project, `unit-fresh`: `vitest.setup.fresh.ts` stubs the
  `Deno.env` that Fresh reads while it loads.
- Tests of `qwik` send requests through Qwik Router's own request handler, in the project `unit-qwik`. No build runs: an
  alias in `vitest.config.ts` replaces the module that Qwik's Vite plugin generates.
- `compatibility.yaml` tests `effect`, `fresh` and `qwik` with the lowest framework version in their range, the newest patch of every
  minor and every prerelease in the range. `scripts/framework-versions.ts` picks them, and only reads caret ranges. To reproduce a job,
  run `node scripts/framework-version.ts pin <package> <version>` and `pnpm install --no-frozen-lockfile` in a copy of the repo:
  `pin` rewrites the manifests and the smoke tests.
- `runtime-tests/` holds the Deno smoke test, using `Deno.test` and `node:assert`.
- Vitest's typecheck project uses the explicit `tsconfig.typecheck.json`. Without one it checks no file.

## Publishing

- `tsc` is TS 7, but `deno publish` type-checks with Deno's bundled TS 6.0.3, so `pnpm publish:dry-run` must
  pass too (a missing return type is TS9013 on 7 and TS9007 on 6).
- Each package needs a `deno.json` with name, version, license and exports. Its version is mandatory, and
  Changesets bumps `package.json` only, so `pnpm sync` (run by `pnpm changeset:version`) copies name, version,
  license and exports into `deno.json`. `package.json` is the source of truth for those four fields; `exports` must be
  a flat map of string paths. The script fails on `catalog:` dependencies and on packages missing from the workspace.
- Every member must be listed in the root `deno.json` workspace.
- Published packages use plain version ranges, never `catalog:`. The repo has no catalogs.
- JSR has no peer dependencies. A framework goes in `dependencies` with a caret and the lowest version that passes the tests,
  so that a host in that range keeps one copy. A host outside it gets a second copy without a warning. `qwik` also
  pins `@qwik.dev/router` and `@qwik.dev/core` in `devDependencies`: Deno has no lockfile here, and two versions of them do
  not load together. Move both pins at every Qwik release, and the version under "Tested with" in its README.
- `nodeModulesDir` stays `none` in the root `deno.json`.
- Each `deno.json` excludes tests, `test-support/`, `package.json` and `tsconfig*.json` from the published files.
- Release is manual (`release.yaml`, `workflow_dispatch`). Never run `deno publish` without `--dry-run` locally.
