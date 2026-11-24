# AGENTS.md

pnpm monorepo of WebAuthn passkey libraries (TypeScript 7, Vitest, oxlint/oxfmt, Changesets), published to JSR
with `deno publish`. Packages are placeholders for now: `packages/core` (`@ionaru/passkeys`),
`packages/effect` (`@ionaru/effect-passkeys`), `packages/fresh` (`@ionaru/fresh-passkeys`).

## Naming

- No single-letter names for variables, parameters, functions, or any other identifier.
- No abbreviated or shortened words. Spell names out in full.
  - Use `error`, not `e` or `err`.
  - Use `message`, not `msg`.
  - Use `request`, not `req`; `response`, not `res`.
- Apply the same rules to type parameters (generics): use `Type`, `Element`, `Key`, etc., not `T`, `E`, `K`.

## Commands

- `pnpm check`: format check, lint and typecheck. Run before considering work done.
- `pnpm fix`: format and apply lint fixes.
- `pnpm test`: unit, type (`*.test-d.ts`) and browser tests. `pnpm test:unit` skips the browsers.
- `pnpm test:deno`: Deno smoke test in `runtime-tests/`.
- `pnpm publish:dry-run`: `deno publish --dry-run` for every package.
- `pnpm changeset`: add a changeset for a user-facing change.
- `pnpm sync`: copy name, version, license and exports from each `package.json` into its `deno.json`. `pnpm sync:check` only checks (part of `pnpm check`).

## Architecture

- `core` uses Web APIs only: no Node globals (`process`, `Buffer`), enforced by lint.
- The `./client` export of core ships to browsers. Keep server code out of it.
- Adapters (`effect`, `fresh`) depend on core through `"@ionaru/passkeys": "workspace:*"`.
- Source is `.ts` with `.ts` import extensions. Exports point at `./src/*.ts`; there is no build step.
- Everything exported has an explicit type (`isolatedDeclarations`).

## Tests

- Unit tests: `packages/*/src/**/*.test.ts` (Node). Type tests: `*.test-d.ts`. Browser tests:
  `*.browser.test.ts` (chromium, firefox, webkit via Playwright).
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
- `nodeModulesDir` stays `none` in the root `deno.json`.
- Each `deno.json` excludes tests, `package.json` and `tsconfig*.json` from the published files.
- Release is manual (`release.yaml`, `workflow_dispatch`). Never run `deno publish` without `--dry-run` locally.
