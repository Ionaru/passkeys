# passkeys

A pnpm monorepo of TypeScript libraries for WebAuthn passkeys, published to JSR. The core package, the
Effect package, the Qwik plugin and version 2 of the Fresh plugin are written but not published yet.

## Packages

| Directory         | Name                      | JSR                                                                                                                         | Notes                                                  |
| ----------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `packages/core`   | `@ionaru/passkeys`        | [![JSR version](https://jsr.io/badges/@ionaru/passkeys?style=for-the-badge)](https://jsr.io/@ionaru/passkeys)               | Core: `./api`, `./server`, `./client`, `./testing`.    |
| `packages/effect` | `@ionaru/effect-passkeys` | [![JSR version](https://jsr.io/badges/@ionaru/effect-passkeys?style=for-the-badge)](https://jsr.io/@ionaru/effect-passkeys) | Effect 4 `HttpApi`, depends on core and `effect`       |
| `packages/fresh`  | `@ionaru/fresh-passkeys`  | [![JSR version](https://jsr.io/badges/@ionaru/fresh-passkeys?style=for-the-badge)](https://jsr.io/@ionaru/fresh-passkeys)   | Fresh 2.x plugin, depends on core and `@fresh/core`    |
| `packages/qwik`   | `@ionaru/qwik-passkeys`   | [![JSR version](https://jsr.io/badges/@ionaru/qwik-passkeys?style=for-the-badge)](https://jsr.io/@ionaru/qwik-passkeys)     | Qwik v2 plugin, depends on core and `@qwik.dev/router` |

## Stack

- pnpm 12 workspace, Node 24 or newer.
- TypeScript 7 (native `tsc`).
- Vitest 5 for unit tests, type tests (`*.test-d.ts`) and browser tests (Playwright: chromium, firefox, webkit).
- oxlint and oxfmt for lint and formatting.
- Changesets for versioning.
- Deno 2.9 only as the JSR publisher and for a runtime smoke test.

## Commands

| Command                | What it does                                                        |
| ---------------------- | ------------------------------------------------------------------- |
| `pnpm install`         | Install dependencies.                                               |
| `pnpm check`           | Format check, lint and typecheck. Run before considering work done. |
| `pnpm fix`             | Format and apply lint fixes.                                        |
| `pnpm test`            | Unit tests, type tests and browser tests.                           |
| `pnpm test:unit`       | Unit tests and type tests only, no browsers needed.                 |
| `pnpm test:deno`       | Smoke test under Deno (`runtime-tests/`).                           |
| `pnpm publish:dry-run` | `deno publish --dry-run` for all packages.                          |
| `pnpm changeset`       | Add a changeset.                                                    |
| `pnpm sync`            | Copy name, version, license and exports into each `deno.json`.      |
| `pnpm sync:check`      | Fail if a `deno.json` is out of step with its `package.json`.       |

Browser tests need the Playwright browsers: `pnpm exec playwright install chromium firefox webkit`.

## Editor

VS Code does not bundle TypeScript 7 yet. Install the recommended `TypeScriptTeam.native-preview` extension
(listed in `.vscode/extensions.json`).

## Publishing

Release is manual: `.github/workflows/release.yaml` runs on `workflow_dispatch` only, and every JSR package must first be
linked to this repository in its JSR settings.
The version workflow opens a "Version packages" pull request from the changesets, and never publishes.
Changesets bumps `package.json` only, and each package's `deno.json` carries its own mandatory version.
The version workflow runs `pnpm sync` after `changeset version`, so the bumped `package.json` fields reach `deno.json`.
`pnpm check` fails when they drift apart.
