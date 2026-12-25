import fs from 'node:fs';
import path from 'node:path';

/** A framework that one of the packages supports in a range of versions. */
export interface Framework {
  /** Directory below `packages/`. */
  readonly package: string;
  /** Name in the `dependencies` of that package. */
  readonly dependency: string;
  /** Packages released together with the framework that only work at the same version. */
  readonly companions: readonly string[];
}

/** One job of the compatibility workflow. */
export interface MatrixEntry {
  readonly package: string;
  readonly version: string;
  /** Whether this is the oldest version in the range. */
  readonly lowest: boolean;
}

/** Returns every published version of the package at a registry URL. */
export type FetchVersions = (packageUrl: string) => Promise<readonly string[]>;

export class FrameworkVersionsError extends Error {
  override readonly name = 'FrameworkVersionsError';
}

export const frameworks: readonly Framework[] = [
  { package: 'effect', dependency: 'effect', companions: ['@effect/vitest'] },
  { package: 'fresh', dependency: 'fresh', companions: [] },
  { package: 'qwik', dependency: '@qwik.dev/router', companions: ['@qwik.dev/core'] },
];

interface Version {
  readonly text: string;
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

type Manifest = Record<string, unknown>;

const versionPattern = /^(\d+)\.(\d+)\.(\d+)(?:-([\dA-Za-z.-]+))?(?:\+.*)?$/;
const jsrPattern = /^jsr:(@([^/@]+)\/([^/@]+))@(.+)$/;
const numericPattern = /^\d+$/;
const dependencyFields = ['dependencies', 'devDependencies'];

function parseVersion(text: string): Version {
  const match = versionPattern.exec(text);
  if (match === null) {
    throw new FrameworkVersionsError(`${text} is not a version`);
  }
  const [, major, minor, patch, prerelease] = match;
  return {
    text,
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease === undefined ? [] : prerelease.split('.'),
  };
}

function comparePrereleaseParts(left: string, right: string): number {
  const leftIsNumeric = numericPattern.test(left);
  const rightIsNumeric = numericPattern.test(right);
  if (leftIsNumeric && rightIsNumeric) {
    return Number(left) - Number(right);
  }
  if (leftIsNumeric !== rightIsNumeric) {
    return leftIsNumeric ? -1 : 1;
  }
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/** Orders versions by the precedence rules of Semantic Versioning. */
function compareVersions(left: Version, right: Version): number {
  const difference =
    left.major - right.major || left.minor - right.minor || left.patch - right.patch;
  if (difference !== 0) {
    return difference;
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    return right.prerelease.length - left.prerelease.length;
  }
  for (const [index, leftPart] of left.prerelease.entries()) {
    const rightPart = right.prerelease[index];
    if (rightPart === undefined) {
      return 1;
    }
    const partDifference = comparePrereleaseParts(leftPart, rightPart);
    if (partDifference !== 0) {
      return partDifference;
    }
  }
  return left.prerelease.length - right.prerelease.length;
}

function parseCaretRange(range: string): Version {
  if (!range.startsWith('^')) {
    throw new FrameworkVersionsError(`${range} is not a caret range`);
  }
  const minimum = parseVersion(range.slice(1));
  if (minimum.major === 0) {
    throw new FrameworkVersionsError(`${range} has major version 0, which is not supported`);
  }
  return minimum;
}

/** Like package managers do, accepts a prerelease only of the exact version that the range starts with a prerelease of. */
function isInRange(version: Version, minimum: Version): boolean {
  if (version.major !== minimum.major || compareVersions(version, minimum) < 0) {
    return false;
  }
  return (
    version.prerelease.length === 0 ||
    (minimum.prerelease.length > 0 &&
      version.minor === minimum.minor &&
      version.patch === minimum.patch)
  );
}

/**
 * Picks the versions to test from a caret range, oldest first: the lowest one, the newest patch of every minor, and
 * every prerelease in the range.
 */
export function selectVersions(range: string, published: readonly string[]): readonly string[] {
  const minimum = parseCaretRange(range);
  const inRange = published
    .map((text) => parseVersion(text))
    .filter((version) => isInRange(version, minimum))
    .toSorted(compareVersions);
  if (inRange.length === 0) {
    throw new FrameworkVersionsError(`no published version matches ${range}`);
  }
  return inRange
    .filter((version, index) => {
      const next = inRange[index + 1];
      return index === 0 || version.prerelease.length > 0 || next?.minor !== version.minor;
    })
    .map((version) => version.text);
}

function readManifest(file: string): Manifest {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Manifest;
}

function packageManifestPath(rootDirectory: string, framework: Framework): string {
  return path.join(rootDirectory, 'packages', framework.package, 'package.json');
}

function readSpecifier(rootDirectory: string, framework: Framework): string {
  const manifest = readManifest(packageManifestPath(rootDirectory, framework));
  const dependencies = manifest['dependencies'] as Record<string, string> | undefined;
  const specifier = dependencies?.[framework.dependency];
  if (specifier === undefined) {
    throw new FrameworkVersionsError(
      `packages/${framework.package} does not depend on ${framework.dependency}`,
    );
  }
  return specifier;
}

function locate(
  dependency: string,
  specifier: string,
): { readonly packageUrl: string; readonly range: string } {
  const match = jsrPattern.exec(specifier);
  if (match === null) {
    return { packageUrl: `https://registry.npmjs.org/${dependency}`, range: specifier };
  }
  const [, , scope, name, range = ''] = match;
  return { packageUrl: `https://npm.jsr.io/@jsr/${scope}__${name}`, range };
}

/** Reads the published versions from an npm registry. */
export async function fetchPublishedVersions(packageUrl: string): Promise<readonly string[]> {
  const response = await fetch(packageUrl, {
    headers: { accept: 'application/vnd.npm.install-v1+json, application/json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new FrameworkVersionsError(`${packageUrl} answered ${response.status}`);
  }
  const { versions } = (await response.json()) as { versions: Record<string, unknown> };
  return Object.keys(versions);
}

/** Lists the versions to test for every framework, from the ranges in the package manifests. */
export async function createMatrix(
  rootDirectory: string,
  fetchVersions: FetchVersions,
): Promise<readonly MatrixEntry[]> {
  const entries = await Promise.all(
    frameworks.map(async (framework) => {
      const specifier = readSpecifier(rootDirectory, framework);
      const { packageUrl, range } = locate(framework.dependency, specifier);
      const versions = selectVersions(range, await fetchVersions(packageUrl));
      return versions.map((version, index) => ({
        package: framework.package,
        version,
        lowest: index === 0,
      }));
    }),
  );
  return entries.flat();
}

function findFramework(packageDirectory: string): Framework {
  const framework = frameworks.find((candidate) => candidate.package === packageDirectory);
  if (framework === undefined) {
    throw new FrameworkVersionsError(`${packageDirectory} has no framework to pin`);
  }
  return framework;
}

function pinManifest(file: string, names: readonly string[], version: string): void {
  const manifest = readManifest(file);
  for (const field of dependencyFields) {
    const dependencies = manifest[field] as Record<string, string> | undefined;
    for (const name of names) {
      const specifier = dependencies?.[name];
      if (dependencies !== undefined && specifier !== undefined) {
        const jsrName = jsrPattern.exec(specifier)?.[1];
        dependencies[name] = jsrName === undefined ? version : `jsr:${jsrName}@${version}`;
      }
    }
  }
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
}

/** Deno resolves a `jsr:` import by itself, so the smoke tests need the same version as the manifests. */
function pinRuntimeTests(rootDirectory: string, jsrName: string, version: string): void {
  const directory = path.join(rootDirectory, 'runtime-tests');
  for (const name of fs.readdirSync(directory).filter((entry) => entry.endsWith('.ts'))) {
    const file = path.join(directory, name);
    const pinned = fs
      .readFileSync(file, 'utf8')
      .replaceAll(new RegExp(`jsr:${jsrName}@[^'"/]+`, 'g'), `jsr:${jsrName}@${version}`);
    fs.writeFileSync(file, pinned);
  }
}

/** Rewrites the manifests and smoke tests to one exact version of a framework and its companions. */
export function pinFramework(
  rootDirectory: string,
  packageDirectory: string,
  version: string,
): void {
  const framework = findFramework(packageDirectory);
  parseVersion(version);
  const jsrName = jsrPattern.exec(readSpecifier(rootDirectory, framework))?.[1];
  const names = [framework.dependency, ...framework.companions];
  pinManifest(path.join(rootDirectory, 'package.json'), names, version);
  pinManifest(packageManifestPath(rootDirectory, framework), names, version);
  if (jsrName !== undefined) {
    pinRuntimeTests(rootDirectory, jsrName, version);
  }
}

/** Throws unless the package has exactly this version of its framework installed. */
export function verifyInstalled(
  rootDirectory: string,
  packageDirectory: string,
  version: string,
): void {
  const { dependency } = findFramework(packageDirectory);
  const manifest = readManifest(
    path.join(
      rootDirectory,
      'packages',
      packageDirectory,
      'node_modules',
      dependency,
      'package.json',
    ),
  );
  if (manifest['version'] !== version) {
    throw new FrameworkVersionsError(
      `${dependency} ${String(manifest['version'])} is installed, not ${version}`,
    );
  }
}
