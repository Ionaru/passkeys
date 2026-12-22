import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';
import type { BrowserCommand } from 'vitest/node';

/** Answers the passkey prompts of the page with Playwright's virtual authenticator, starting without any passkey. */
const plugInPlaywrightAuthenticator: BrowserCommand = async ({ context }) => {
  await context.credentials.install();
  const passkeys = await context.credentials.get();
  await Promise.all(passkeys.map(({ id }) => context.credentials.delete(id)));
};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['packages/*/src/**/*.test.ts', 'scripts/**/*.test.ts'],
          exclude: ['packages/fresh/**', '**/*.browser.test.ts', '**/node_modules/**'],
          typecheck: {
            enabled: true,
            include: ['packages/*/src/**/*.test-d.ts'],
            // Without an explicit tsconfig Vitest's tsc run checks no file and
            // every type test passes.
            tsconfig: './tsconfig.typecheck.json',
          },
        },
      },
      {
        test: {
          name: 'unit-fresh',
          environment: 'node',
          include: ['packages/fresh/src/**/*.test.ts'],
          exclude: ['**/*.browser.test.ts', '**/node_modules/**'],
          setupFiles: ['./vitest.setup.fresh.ts'],
        },
      },
      {
        test: {
          name: 'browser',
          include: ['packages/*/src/**/*.browser.test.ts'],
          browser: {
            enabled: true,
            headless: true,
            commands: { plugInPlaywrightAuthenticator },
            provider: playwright(),
            instances: [{ browser: 'chromium' }, { browser: 'firefox' }, { browser: 'webkit' }],
          },
        },
      },
    ],
  },
});
