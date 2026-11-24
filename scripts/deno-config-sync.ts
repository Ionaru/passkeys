import fs from 'node:fs';
import path from 'node:path';

export type SyncedField = 'name' | 'version' | 'license' | 'exports';

export interface DenoConfigMismatch {
  readonly file: string;
  readonly field: SyncedField;
  readonly expected: unknown;
  readonly actual: unknown;
}

export interface SyncResult {
  readonly mismatches: readonly DenoConfigMismatch[];
  readonly changedFiles: readonly string[];
}

export class DenoConfigSyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DenoConfigSyncError';
  }
}

interface Member {
  readonly directory: string;
  readonly denoFile: string;
  readonly denoPath: string;
  readonly packageJson: Record<string, unknown>;
  readonly denoJson: Record<string, unknown>;
}

const syncedFields: readonly SyncedField[] = ['name', 'version', 'license', 'exports'];
const dependencyFields: readonly string[] = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/');
}

function readJsonObject(filePath: string, displayPath: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new DenoConfigSyncError(`${displayPath} is not valid JSON: ${reason}`);
  }
  if (!isPlainObject(parsed)) {
    throw new DenoConfigSyncError(`${displayPath} is not a JSON object`);
  }
  return parsed;
}

function readWorkspace(rootDirectory: string): string[] {
  const rootConfigPath = path.join(rootDirectory, 'deno.json');
  const failure = new DenoConfigSyncError(`deno.json at ${rootDirectory} has no workspace array`);
  if (!fs.existsSync(rootConfigPath)) {
    throw failure;
  }
  const rootConfig = readJsonObject(rootConfigPath, 'deno.json');
  const workspace = rootConfig['workspace'];
  if (!Array.isArray(workspace) || !workspace.every((entry) => typeof entry === 'string')) {
    throw failure;
  }
  return workspace as string[];
}

function checkAllPackagesListed(rootDirectory: string, memberPaths: readonly string[]): void {
  const packagesDirectory = path.join(rootDirectory, 'packages');
  if (!fs.existsSync(packagesDirectory)) {
    return;
  }
  const listed = new Set(memberPaths);
  const entries = fs.readdirSync(packagesDirectory, { withFileTypes: true });
  for (const entry of entries.toSorted((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (!fs.existsSync(path.join(packagesDirectory, entry.name, 'package.json'))) {
      continue;
    }
    if (!listed.has(`packages/${entry.name}`)) {
      throw new DenoConfigSyncError(`packages/${entry.name} is not listed in deno.json workspace`);
    }
  }
}

function validatePackageJson(memberPath: string, packageJson: Record<string, unknown>): void {
  for (const field of ['name', 'version', 'license'] as const) {
    const value = packageJson[field];
    if (typeof value !== 'string' || value === '') {
      throw new DenoConfigSyncError(
        `${memberPath}/package.json: ${field} must be a non-empty string`,
      );
    }
  }
  const exportsValue = packageJson['exports'];
  const validExports =
    isPlainObject(exportsValue) &&
    Object.keys(exportsValue).length > 0 &&
    Object.entries(exportsValue).every(
      ([key, value]) => key.startsWith('.') && typeof value === 'string',
    );
  if (!validExports) {
    throw new DenoConfigSyncError(
      `${memberPath}/package.json: exports must be a non-empty object of "." keys with string values`,
    );
  }
  for (const dependencyField of dependencyFields) {
    const dependencies = packageJson[dependencyField];
    if (!isPlainObject(dependencies)) {
      continue;
    }
    for (const [dependencyName, range] of Object.entries(dependencies)) {
      if (typeof range === 'string' && range.startsWith('catalog:')) {
        throw new DenoConfigSyncError(
          `${memberPath}/package.json: ${dependencyField} entry ${dependencyName} uses catalog: (${range}), which Deno cannot resolve; use a plain version range`,
        );
      }
    }
  }
}

function loadMember(rootDirectory: string, memberPath: string): Member {
  const directory = path.join(rootDirectory, memberPath);
  const packagePath = path.join(directory, 'package.json');
  const denoPath = path.join(directory, 'deno.json');
  for (const [filePath, fileName] of [
    [packagePath, 'package.json'],
    [denoPath, 'deno.json'],
  ] as const) {
    if (!fs.existsSync(filePath)) {
      throw new DenoConfigSyncError(`${memberPath} is missing ${fileName}`);
    }
  }
  const packageJson = readJsonObject(packagePath, `${memberPath}/package.json`);
  const denoJson = readJsonObject(denoPath, `${memberPath}/deno.json`);
  validatePackageJson(memberPath, packageJson);
  return { directory, denoFile: `${memberPath}/deno.json`, denoPath, packageJson, denoJson };
}

function rebuildDenoJson(member: Member): Record<string, unknown> {
  const rebuilt: Record<string, unknown> = {};
  for (const field of syncedFields) {
    rebuilt[field] = member.packageJson[field];
  }
  for (const [key, value] of Object.entries(member.denoJson)) {
    if (!(syncedFields as readonly string[]).includes(key)) {
      rebuilt[key] = value;
    }
  }
  return rebuilt;
}

export function syncDenoConfigs(
  rootDirectory: string,
  options: { readonly check: boolean },
): SyncResult {
  const memberPaths = readWorkspace(rootDirectory).map((entry) =>
    toPosix(path.normalize(entry)).replace(/\/$/, ''),
  );
  checkAllPackagesListed(rootDirectory, memberPaths);
  const members = memberPaths.map((memberPath) => loadMember(rootDirectory, memberPath));

  const mismatches: DenoConfigMismatch[] = [];
  const membersToWrite: Member[] = [];
  for (const member of members) {
    let hasMismatch = false;
    for (const field of syncedFields) {
      const expected = member.packageJson[field];
      const actual = member.denoJson[field];
      if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        mismatches.push({ file: member.denoFile, field, expected, actual });
        hasMismatch = true;
      }
    }
    if (hasMismatch) {
      membersToWrite.push(member);
    }
  }

  if (options.check) {
    return { mismatches, changedFiles: [] };
  }
  for (const member of membersToWrite) {
    fs.writeFileSync(member.denoPath, `${JSON.stringify(rebuildDenoJson(member), null, 2)}\n`);
  }
  return { mismatches, changedFiles: membersToWrite.map((member) => member.denoFile) };
}
