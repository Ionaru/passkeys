import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DenoConfigSyncError, syncDenoConfigs } from './deno-config-sync.ts';

const commandLineScript = path.join(import.meta.dirname, 'sync-deno-config.ts');

const corePackageJson = {
  name: '@ionaru/passkeys',
  version: '0.2.0',
  license: 'MIT',
  exports: { '.': './src/mod.ts' },
};

const coreDenoJson = {
  name: '@ionaru/passkeys',
  version: '0.1.0',
  license: 'MIT',
  exports: { '.': './src/mod.ts' },
  publish: { exclude: ['**/*.test.ts'] },
};

let root = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'deno-config-sync-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function writeText(relativePath: string, content: string): void {
  const absolutePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content);
}

function writeJson(relativePath: string, value: unknown): void {
  writeText(relativePath, JSON.stringify(value, null, 2) + '\n');
}

function readText(relativePath: string): string {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function readJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(readText(relativePath)) as Record<string, unknown>;
}

function writeRootConfig(workspace: unknown): void {
  writeJson('deno.json', { workspace });
}

function writeMember(directory: string, packageJson: unknown, denoJson: unknown): void {
  writeJson(`packages/${directory}/package.json`, packageJson);
  writeJson(`packages/${directory}/deno.json`, denoJson);
}

/** Root with the single example member `packages/core`. */
function writeCoreRepository(): void {
  writeRootConfig(['./packages/core']);
  writeMember('core', corePackageJson, coreDenoJson);
}

/** Snapshot of every file under the root, keyed by relative path. */
function snapshotFiles(): Record<string, string> {
  const snapshot: Record<string, string> = {};
  const visit = (relativeDirectory: string): void => {
    for (const entry of fs.readdirSync(path.join(root, relativeDirectory), {
      withFileTypes: true,
    })) {
      const relativePath = path.posix.join(relativeDirectory, entry.name);
      if (entry.isDirectory()) {
        visit(relativePath);
      } else {
        snapshot[relativePath] = readText(relativePath);
      }
    }
  };
  visit('.');
  return snapshot;
}

function captureError(action: () => unknown): Error {
  try {
    action();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected the action to throw');
}

describe('B1: workspace members', () => {
  it('throws when the root deno.json is missing', () => {
    const error = captureError(() => syncDenoConfigs(root, { check: false }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(error.name).toBe('DenoConfigSyncError');
    expect(error.message).toBe(`deno.json at ${root} has no workspace array`);
  });

  it('throws when workspace is missing', () => {
    writeJson('deno.json', {});
    const error = captureError(() => syncDenoConfigs(root, { check: true }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(error.message).toBe(`deno.json at ${root} has no workspace array`);
  });

  it('throws when workspace is not an array', () => {
    writeRootConfig('./packages/core');
    const error = captureError(() => syncDenoConfigs(root, { check: true }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(error.message).toBe(`deno.json at ${root} has no workspace array`);
  });

  it('throws when workspace contains a non-string entry', () => {
    writeRootConfig(['./packages/core', 42]);
    const error = captureError(() => syncDenoConfigs(root, { check: true }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(error.message).toBe(`deno.json at ${root} has no workspace array`);
  });

  it('resolves entries relative to the root', () => {
    writeCoreRepository();
    const result = syncDenoConfigs(root, { check: true });
    expect(result.mismatches.map((mismatch) => mismatch.file)).toEqual(['packages/core/deno.json']);
  });
});

describe('B2: packages directory must match the workspace', () => {
  it('throws for a package directory that is not listed', () => {
    writeCoreRepository();
    writeMember('extra', corePackageJson, coreDenoJson);
    const error = captureError(() => syncDenoConfigs(root, { check: true }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(error.message).toContain('packages/extra');
    expect(error.message).toContain('not listed in deno.json workspace');
  });

  it('throws even when the unlisted directory only has a package.json', () => {
    writeCoreRepository();
    writeJson('packages/lonely/package.json', { name: 'lonely' });
    const error = captureError(() => syncDenoConfigs(root, { check: true }));
    expect(error.message).toContain('packages/lonely');
    expect(error.message).toContain('not listed in deno.json workspace');
  });

  it('ignores a packages directory without a package.json', () => {
    writeCoreRepository();
    fs.mkdirSync(path.join(root, 'packages', 'empty'));
    expect(() => syncDenoConfigs(root, { check: true })).not.toThrow();
  });

  it('accepts a missing packages directory', () => {
    writeRootConfig([]);
    expect(syncDenoConfigs(root, { check: false })).toEqual({
      mismatches: [],
      changedFiles: [],
    });
  });
});

describe('B3: members need both files', () => {
  it('throws when package.json is missing', () => {
    writeRootConfig(['./packages/core']);
    writeJson('packages/core/deno.json', coreDenoJson);
    const error = captureError(() => syncDenoConfigs(root, { check: true }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(error.message).toContain('packages/core');
    expect(error.message).toContain('package.json');
  });

  it('throws when deno.json is missing', () => {
    writeRootConfig(['./packages/core']);
    writeJson('packages/core/package.json', corePackageJson);
    const error = captureError(() => syncDenoConfigs(root, { check: false }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(error.message).toContain('packages/core');
    expect(error.message).toContain('deno.json');
  });

  it('throws for a listed member directory that does not exist', () => {
    writeRootConfig(['./packages/ghost']);
    const error = captureError(() => syncDenoConfigs(root, { check: true }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(error.message).toContain('packages/ghost');
  });
});

describe('B4: package.json field validation', () => {
  const invalidCases: ReadonlyArray<readonly [string, string, unknown]> = [
    ['name missing', 'name', undefined],
    ['name empty', 'name', ''],
    ['name not a string', 'name', 5],
    ['version missing', 'version', undefined],
    ['version empty', 'version', ''],
    ['version not a string', 'version', 1],
    ['license missing', 'license', undefined],
    ['license empty', 'license', ''],
    ['license not a string', 'license', ['MIT']],
    ['exports missing', 'exports', undefined],
    ['exports empty object', 'exports', {}],
    ['exports a string', 'exports', './src/mod.ts'],
    ['exports an array', 'exports', ['./src/mod.ts']],
    ['exports null', 'exports', null],
    ['exports key without a leading dot', 'exports', { client: './x.ts' }],
    ['exports value not a string', 'exports', { '.': 1 }],
    ['exports conditional value', 'exports', { '.': { import: './x.ts' } }],
  ];

  it.each(invalidCases)('throws when %s', (_label, field, value) => {
    writeRootConfig(['./packages/core']);
    const packageJson: Record<string, unknown> = { ...corePackageJson };
    if (value === undefined) {
      delete packageJson[field];
    } else {
      packageJson[field] = value;
    }
    writeMember('core', packageJson, coreDenoJson);
    const error = captureError(() => syncDenoConfigs(root, { check: true }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(error.message).toContain('packages/core');
    expect(error.message).toContain(field);
  });

  it('accepts multiple exports entries that start with a dot', () => {
    writeRootConfig(['./packages/core']);
    const exportsField = { '.': './src/mod.ts', './client': './src/client/mod.ts' };
    writeMember(
      'core',
      { ...corePackageJson, exports: exportsField },
      { ...coreDenoJson, exports: exportsField },
    );
    expect(syncDenoConfigs(root, { check: true }).mismatches).toEqual([
      { file: 'packages/core/deno.json', field: 'version', expected: '0.2.0', actual: '0.1.0' },
    ]);
  });
});

describe('B5: catalog dependencies', () => {
  const dependencyFields = [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ];

  it.each(dependencyFields)('throws for a catalog: value in %s', (dependencyField) => {
    writeRootConfig(['./packages/core']);
    writeMember(
      'core',
      { ...corePackageJson, [dependencyField]: { effect: 'catalog:' } },
      coreDenoJson,
    );
    const error = captureError(() => syncDenoConfigs(root, { check: true }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(error.message).toContain('packages/core');
    expect(error.message).toContain('effect');
    expect(error.message).toContain('catalog:');
  });

  it('throws for a named catalog value', () => {
    writeRootConfig(['./packages/core']);
    writeMember(
      'core',
      { ...corePackageJson, dependencies: { effect: 'catalog:default' } },
      coreDenoJson,
    );
    const error = captureError(() => syncDenoConfigs(root, { check: true }));
    expect(error.message).toContain('effect');
    expect(error.message).toContain('catalog:');
  });

  it('accepts workspace, jsr and plain range dependencies', () => {
    writeRootConfig(['./packages/core']);
    writeMember(
      'core',
      {
        ...corePackageJson,
        dependencies: {
          '@ionaru/other': 'workspace:*',
          fresh: 'jsr:@fresh/core@^2.3.3',
          effect: '^4.1.2',
        },
        devDependencies: { vitest: '4.0.0' },
      },
      coreDenoJson,
    );
    expect(() => syncDenoConfigs(root, { check: true })).not.toThrow();
  });
});

describe('B6: validation before any write', () => {
  it('leaves every file byte-identical when a later member is invalid', () => {
    writeRootConfig(['./packages/core', './packages/broken']);
    writeMember('core', corePackageJson, coreDenoJson);
    writeMember('broken', { ...corePackageJson, version: '' }, coreDenoJson);
    const before = snapshotFiles();
    const error = captureError(() => syncDenoConfigs(root, { check: false }));
    expect(error).toBeInstanceOf(DenoConfigSyncError);
    expect(snapshotFiles()).toEqual(before);
  });

  it('leaves files untouched when a later member has a catalog dependency', () => {
    writeRootConfig(['./packages/core', './packages/broken']);
    writeMember('core', corePackageJson, coreDenoJson);
    writeMember(
      'broken',
      { ...corePackageJson, dependencies: { effect: 'catalog:' } },
      coreDenoJson,
    );
    const before = snapshotFiles();
    expect(() => syncDenoConfigs(root, { check: false })).toThrow(DenoConfigSyncError);
    expect(snapshotFiles()).toEqual(before);
  });

  it('leaves files untouched when a later member lacks a deno.json', () => {
    writeRootConfig(['./packages/core', './packages/broken']);
    writeMember('core', corePackageJson, coreDenoJson);
    writeJson('packages/broken/package.json', corePackageJson);
    const before = snapshotFiles();
    expect(() => syncDenoConfigs(root, { check: false })).toThrow(DenoConfigSyncError);
    expect(snapshotFiles()).toEqual(before);
  });

  it('leaves files untouched when a package directory is unlisted', () => {
    writeCoreRepository();
    writeMember('extra', corePackageJson, coreDenoJson);
    const before = snapshotFiles();
    expect(() => syncDenoConfigs(root, { check: false })).toThrow(DenoConfigSyncError);
    expect(snapshotFiles()).toEqual(before);
  });
});

describe('B7: mismatch detection', () => {
  it('reports the version mismatch of the example', () => {
    writeCoreRepository();
    const result = syncDenoConfigs(root, { check: true });
    expect(result.mismatches).toEqual([
      { file: 'packages/core/deno.json', field: 'version', expected: '0.2.0', actual: '0.1.0' },
    ]);
  });

  it('reports no mismatches when the four fields agree', () => {
    writeRootConfig(['./packages/core']);
    writeMember('core', corePackageJson, { ...coreDenoJson, version: '0.2.0' });
    expect(syncDenoConfigs(root, { check: true }).mismatches).toEqual([]);
  });

  it('reports a missing field with actual undefined', () => {
    writeRootConfig(['./packages/core']);
    const { license: _license, ...withoutLicense } = coreDenoJson;
    writeMember('core', { ...corePackageJson, version: '0.1.0' }, withoutLicense);
    const result = syncDenoConfigs(root, { check: true });
    expect(result.mismatches).toEqual([
      { file: 'packages/core/deno.json', field: 'license', expected: 'MIT', actual: undefined },
    ]);
    expect(result.mismatches[0]?.actual).toBeUndefined();
  });

  it('treats exports with the same entries in a different key order as a mismatch', () => {
    writeRootConfig(['./packages/core']);
    writeMember(
      'core',
      {
        ...corePackageJson,
        version: '0.1.0',
        exports: { '.': './src/mod.ts', './client': './src/client/mod.ts' },
      },
      {
        ...coreDenoJson,
        exports: { './client': './src/client/mod.ts', '.': './src/mod.ts' },
      },
    );
    const result = syncDenoConfigs(root, { check: true });
    expect(result.mismatches).toEqual([
      {
        file: 'packages/core/deno.json',
        field: 'exports',
        expected: { '.': './src/mod.ts', './client': './src/client/mod.ts' },
        actual: { './client': './src/client/mod.ts', '.': './src/mod.ts' },
      },
    ]);
  });

  it('lists mismatches in workspace order, then SyncedField order', () => {
    writeRootConfig(['./packages/zeta', './packages/alpha']);
    const zetaPackage = {
      name: 'zeta',
      version: '2.0.0',
      license: 'MIT',
      exports: { '.': './zeta.ts' },
    };
    const alphaPackage = {
      name: 'alpha',
      version: '1.0.0',
      license: 'MIT',
      exports: { '.': './alpha.ts' },
    };
    writeMember('zeta', zetaPackage, {
      name: 'zeta',
      version: '1.0.0',
      license: 'ISC',
      exports: { '.': './zeta.ts' },
    });
    writeMember('alpha', alphaPackage, {
      name: 'other',
      version: '1.0.0',
      license: 'MIT',
      exports: { '.': './old.ts' },
    });
    const result = syncDenoConfigs(root, { check: true });
    expect(result.mismatches.map((mismatch) => [mismatch.file, mismatch.field])).toEqual([
      ['packages/zeta/deno.json', 'version'],
      ['packages/zeta/deno.json', 'license'],
      ['packages/alpha/deno.json', 'name'],
      ['packages/alpha/deno.json', 'exports'],
    ]);
  });
});

describe('B8: write mode', () => {
  it('rewrites the example with the new version and publish kept after exports', () => {
    writeCoreRepository();
    const result = syncDenoConfigs(root, { check: false });
    expect(result.changedFiles).toEqual(['packages/core/deno.json']);
    expect(result.mismatches).toEqual([
      { file: 'packages/core/deno.json', field: 'version', expected: '0.2.0', actual: '0.1.0' },
    ]);
    const expected = {
      name: '@ionaru/passkeys',
      version: '0.2.0',
      license: 'MIT',
      exports: { '.': './src/mod.ts' },
      publish: { exclude: ['**/*.test.ts'] },
    };
    expect(readText('packages/core/deno.json')).toBe(JSON.stringify(expected, null, 2) + '\n');
    expect(Object.keys(readJson('packages/core/deno.json'))).toEqual([
      'name',
      'version',
      'license',
      'exports',
      'publish',
    ]);
  });

  it('puts the four fields first and keeps other keys in their original order', () => {
    writeRootConfig(['./packages/core']);
    writeMember('core', corePackageJson, {
      publish: { exclude: ['a'] },
      imports: { x: 'jsr:@std/x@^1' },
      exports: { '.': './old.ts' },
      license: 'ISC',
      version: '0.1.0',
      name: 'old-name',
      tasks: { build: 'echo' },
    });
    syncDenoConfigs(root, { check: false });
    const expected = {
      name: '@ionaru/passkeys',
      version: '0.2.0',
      license: 'MIT',
      exports: { '.': './src/mod.ts' },
      publish: { exclude: ['a'] },
      imports: { x: 'jsr:@std/x@^1' },
      tasks: { build: 'echo' },
    };
    expect(readText('packages/core/deno.json')).toBe(JSON.stringify(expected, null, 2) + '\n');
  });

  it('uses the key order of package.json exports for the rewrite', () => {
    writeRootConfig(['./packages/core']);
    const exportsField = { '.': './src/mod.ts', './client': './src/client/mod.ts' };
    writeMember(
      'core',
      { ...corePackageJson, exports: exportsField },
      {
        ...coreDenoJson,
        version: '0.2.0',
        exports: { './client': './src/client/mod.ts', '.': './src/mod.ts' },
      },
    );
    syncDenoConfigs(root, { check: false });
    expect(Object.keys(readJson('packages/core/deno.json')['exports'] as object)).toEqual([
      '.',
      './client',
    ]);
  });

  it('adds a missing field and leaves other values unchanged', () => {
    writeRootConfig(['./packages/core']);
    writeMember(
      'core',
      { ...corePackageJson, version: '0.1.0' },
      {
        name: '@ionaru/passkeys',
        version: '0.1.0',
        exports: { '.': './src/mod.ts' },
        publish: { exclude: ['x'] },
      },
    );
    syncDenoConfigs(root, { check: false });
    expect(readText('packages/core/deno.json')).toBe(
      JSON.stringify(
        {
          name: '@ionaru/passkeys',
          version: '0.1.0',
          license: 'MIT',
          exports: { '.': './src/mod.ts' },
          publish: { exclude: ['x'] },
        },
        null,
        2,
      ) + '\n',
    );
  });

  it('does not write deno.json files without a mismatch, whatever their formatting', () => {
    writeRootConfig(['./packages/core', './packages/other']);
    writeMember('core', corePackageJson, coreDenoJson);
    const otherPackage = {
      name: 'other',
      version: '1.0.0',
      license: 'MIT',
      exports: { '.': './other.ts' },
    };
    writeJson('packages/other/package.json', otherPackage);
    const compactText = JSON.stringify(otherPackage); // no indentation, no trailing newline
    writeText('packages/other/deno.json', compactText);
    const packageJsonBefore = {
      core: readText('packages/core/package.json'),
      other: readText('packages/other/package.json'),
    };

    const result = syncDenoConfigs(root, { check: false });

    expect(result.changedFiles).toEqual(['packages/core/deno.json']);
    expect(readText('packages/other/deno.json')).toBe(compactText);
    expect(readText('packages/core/package.json')).toBe(packageJsonBefore.core);
    expect(readText('packages/other/package.json')).toBe(packageJsonBefore.other);
  });

  it('lists changedFiles in workspace order', () => {
    writeRootConfig(['./packages/zeta', './packages/alpha']);
    for (const name of ['zeta', 'alpha']) {
      writeMember(
        name,
        { name, version: '2.0.0', license: 'MIT', exports: { '.': './mod.ts' } },
        { name, version: '1.0.0', license: 'MIT', exports: { '.': './mod.ts' } },
      );
    }
    const result = syncDenoConfigs(root, { check: false });
    expect(result.changedFiles).toEqual(['packages/zeta/deno.json', 'packages/alpha/deno.json']);
    expect(result.mismatches.map((mismatch) => mismatch.file)).toEqual([
      'packages/zeta/deno.json',
      'packages/alpha/deno.json',
    ]);
  });
});

describe('B9: check mode', () => {
  it('writes nothing and returns empty changedFiles', () => {
    writeCoreRepository();
    const before = snapshotFiles();
    const result = syncDenoConfigs(root, { check: true });
    expect(result.changedFiles).toEqual([]);
    expect(result.mismatches).toHaveLength(1);
    expect(snapshotFiles()).toEqual(before);
  });
});

describe('B10: idempotence', () => {
  it('reports nothing on a second write run', () => {
    writeCoreRepository();
    const first = syncDenoConfigs(root, { check: false });
    expect(first.changedFiles).toEqual(['packages/core/deno.json']);
    const afterFirst = snapshotFiles();
    expect(syncDenoConfigs(root, { check: false })).toEqual({
      mismatches: [],
      changedFiles: [],
    });
    expect(snapshotFiles()).toEqual(afterFirst);
  });

  it('check mode finds nothing after a write run', () => {
    writeCoreRepository();
    syncDenoConfigs(root, { check: false });
    expect(syncDenoConfigs(root, { check: true })).toEqual({
      mismatches: [],
      changedFiles: [],
    });
  });
});

describe('B11: command line', () => {
  function runCli(
    commandArguments: readonly string[],
    options: { readonly cwd?: string } = {},
  ): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
    const result = spawnSync(process.execPath, [commandLineScript, ...commandArguments], {
      encoding: 'utf8',
      cwd: options.cwd ?? os.tmpdir(),
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  it('write mode prints updated <file> per changed file and exits 0', () => {
    writeCoreRepository();
    const result = runCli(['--root', root]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(['updated packages/core/deno.json']);
    expect(readJson('packages/core/deno.json')['version']).toBe('0.2.0');
  });

  it('write mode with nothing to change prints the in-sync message and exits 0', () => {
    writeRootConfig(['./packages/core']);
    writeMember('core', corePackageJson, { ...coreDenoJson, version: '0.2.0' });
    const result = runCli(['--root', root]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('deno.json files already in sync');
  });

  it('check mode prints a line per mismatch on stderr and exits 1', () => {
    writeCoreRepository();
    const before = snapshotFiles();
    const result = runCli(['--check', '--root', root]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim().split('\n')).toEqual([
      'packages/core/deno.json: version is "0.1.0", package.json has "0.2.0"',
    ]);
    expect(snapshotFiles()).toEqual(before);
  });

  it('check mode prints missing when the field is absent', () => {
    writeRootConfig(['./packages/core']);
    const { license: _license, ...withoutLicense } = coreDenoJson;
    writeMember('core', { ...corePackageJson, version: '0.1.0' }, withoutLicense);
    const result = runCli(['--check', '--root', root]);
    expect(result.status).toBe(1);
    expect(result.stderr.trim().split('\n')).toEqual([
      'packages/core/deno.json: license is missing, package.json has "MIT"',
    ]);
  });

  it('check mode prints JSON for object values', () => {
    writeRootConfig(['./packages/core']);
    writeMember(
      'core',
      { ...corePackageJson, version: '0.1.0' },
      {
        ...coreDenoJson,
        exports: { '.': './old.ts' },
      },
    );
    const result = runCli(['--check', '--root', root]);
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(
      'packages/core/deno.json: exports is {".":"./old.ts"}, package.json has {".":"./src/mod.ts"}',
    );
  });

  it('check mode with no mismatches prints the in-sync message and exits 0', () => {
    writeRootConfig(['./packages/core']);
    writeMember('core', corePackageJson, { ...coreDenoJson, version: '0.2.0' });
    const result = runCli(['--check', '--root', root]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('deno.json files in sync');
    expect(result.stderr).toBe('');
  });

  it('prints error: <message> and exits 1 on a DenoConfigSyncError', () => {
    const result = runCli(['--root', root]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe(`error: deno.json at ${root} has no workspace array`);
  });

  it('prints the error in check mode too', () => {
    const result = runCli(['--check', '--root', root]);
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(`error: deno.json at ${root} has no workspace array`);
  });

  it('exits 2 with error: unknown argument for an unknown argument', () => {
    writeCoreRepository();
    const before = snapshotFiles();
    const result = runCli(['--bogus', '--root', root]);
    expect(result.status).toBe(2);
    expect(result.stderr.trim()).toBe('error: unknown argument --bogus');
    expect(snapshotFiles()).toEqual(before);
  });

  it('defaults --root to the current working directory', () => {
    writeCoreRepository();
    const result = runCli(['--check'], { cwd: root });
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(
      'packages/core/deno.json: version is "0.1.0", package.json has "0.2.0"',
    );
  });
});
