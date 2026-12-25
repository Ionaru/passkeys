import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createMatrix,
  FrameworkVersionsError,
  pinFramework,
  selectVersions,
  verifyInstalled,
} from './framework-versions.ts';

let root = '';

function writeText(relativePath: string, content: string): void {
  const absolutePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content);
}

function readText(relativePath: string): string {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function readJson(relativePath: string): unknown {
  return JSON.parse(readText(relativePath));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'framework-versions-'));
  const manifests = {
    'package.json': { devDependencies: { '@effect/vitest': '4.1.2', effect: '4.1.2' } },
    'packages/effect/package.json': { dependencies: { effect: '^4.0.0' } },
    'packages/fresh/package.json': { dependencies: { fresh: 'jsr:@fresh/core@^2.0.0' } },
    'packages/qwik/package.json': {
      dependencies: { '@ionaru/passkeys': 'workspace:*', '@qwik.dev/router': '^2.0.0-rc.5' },
      devDependencies: { '@qwik.dev/core': '2.0.0-rc.6', '@qwik.dev/router': '2.0.0-rc.6' },
    },
  };
  for (const [file, manifest] of Object.entries(manifests)) {
    writeText(file, JSON.stringify(manifest));
  }
  writeText('runtime-tests/fresh_test.ts', "import { App } from 'jsr:@fresh/core@^2.3.3';\n");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('selectVersions', () => {
  it('picks the lowest version and the newest patch of every minor', () => {
    const published = ['2.10.0', '2.0.0', '2.0.1', '2.0.2', '2.1.0', '2.1.10', '2.1.9'];
    expect(selectVersions('^2.0.0', published)).toEqual(['2.0.0', '2.0.2', '2.1.10', '2.10.0']);
  });

  it('leaves out other majors, older versions and prereleases', () => {
    const published = ['1.9.0', '2.0.9', '2.1.0-rc.1', '2.1.0', '2.2.0-rc.1', '3.0.0'];
    expect(selectVersions('^2.1.0', published)).toEqual(['2.1.0']);
  });

  it('picks every prerelease of the version that the range starts at', () => {
    const published = [
      '2.0.0-beta.47',
      '2.0.0-rc.4',
      '2.0.0-rc.10',
      '2.0.0-rc.5',
      '2.0.0-rc.6',
      '2.0.0',
      '2.0.1',
      '2.1.0-rc.0',
    ];
    expect(selectVersions('^2.0.0-rc.5', published)).toEqual([
      '2.0.0-rc.5',
      '2.0.0-rc.6',
      '2.0.0-rc.10',
      '2.0.1',
    ]);
  });

  it.each(['~2.0.0', '2.0.0', '^0.1.0', '^2', '^9.0.0'])('throws for %s', (range) => {
    expect(() => selectVersions(range, ['2.0.0', '0.1.0'])).toThrow(FrameworkVersionsError);
  });
});

describe('createMatrix', () => {
  it('reads the ranges and asks the registry of each framework', async () => {
    const published: Record<string, readonly string[]> = {
      'https://registry.npmjs.org/effect': ['3.0.0', '4.0.0', '4.1.0'],
      'https://npm.jsr.io/@jsr/fresh__core': ['2.0.0'],
      'https://registry.npmjs.org/@qwik.dev/router': ['2.0.0-rc.5', '2.0.0-rc.6'],
    };
    const matrix = await createMatrix(root, async (packageUrl) => published[packageUrl] ?? []);
    expect(matrix).toEqual([
      { package: 'effect', version: '4.0.0', lowest: true },
      { package: 'effect', version: '4.1.0', lowest: false },
      { package: 'fresh', version: '2.0.0', lowest: true },
      { package: 'qwik', version: '2.0.0-rc.5', lowest: true },
      { package: 'qwik', version: '2.0.0-rc.6', lowest: false },
    ]);
  });
});

describe('pinFramework', () => {
  it('pins Effect and its Vitest package in both manifests', () => {
    pinFramework(root, 'effect', '4.0.0');
    expect(readJson('package.json')).toEqual({
      devDependencies: { '@effect/vitest': '4.0.0', effect: '4.0.0' },
    });
    expect(readJson('packages/effect/package.json')).toEqual({ dependencies: { effect: '4.0.0' } });
  });

  it('pins Fresh in the manifest and in the smoke test', () => {
    pinFramework(root, 'fresh', '2.0.0');
    expect(readJson('packages/fresh/package.json')).toEqual({
      dependencies: { fresh: 'jsr:@fresh/core@2.0.0' },
    });
    expect(readText('runtime-tests/fresh_test.ts')).toBe(
      "import { App } from 'jsr:@fresh/core@2.0.0';\n",
    );
  });

  it('pins Qwik Router and Qwik in every dependency field', () => {
    pinFramework(root, 'qwik', '2.0.0-rc.5');
    expect(readJson('packages/qwik/package.json')).toEqual({
      dependencies: { '@ionaru/passkeys': 'workspace:*', '@qwik.dev/router': '2.0.0-rc.5' },
      devDependencies: { '@qwik.dev/core': '2.0.0-rc.5', '@qwik.dev/router': '2.0.0-rc.5' },
    });
  });

  it('throws for a package without a framework and for an invalid version', () => {
    expect(() => pinFramework(root, 'core', '1.0.0')).toThrow(FrameworkVersionsError);
    expect(() => pinFramework(root, 'effect', 'latest')).toThrow(FrameworkVersionsError);
  });
});

describe('verifyInstalled', () => {
  it('throws when another version is installed', () => {
    writeText('packages/fresh/node_modules/fresh/package.json', '{"version":"2.0.0"}');
    expect(() => verifyInstalled(root, 'fresh', '2.0.0')).not.toThrow();
    expect(() => verifyInstalled(root, 'fresh', '2.1.0')).toThrow(
      'fresh 2.0.0 is installed, not 2.1.0',
    );
  });
});
