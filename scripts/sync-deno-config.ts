import process from 'node:process';
import { DenoConfigSyncError, syncDenoConfigs } from './deno-config-sync.ts';

function describe(value: unknown): string {
  return value === undefined ? 'missing' : JSON.stringify(value);
}

function main(argumentList: readonly string[]): number {
  let check = false;
  let rootDirectory = process.cwd();
  for (let index = 0; index < argumentList.length; index += 1) {
    const argument = argumentList[index];
    if (argument === '--check') {
      check = true;
    } else if (argument === '--root' && index + 1 < argumentList.length) {
      index += 1;
      rootDirectory = argumentList[index] ?? rootDirectory;
    } else {
      console.error(`error: unknown argument ${argument}`);
      return 2;
    }
  }

  try {
    const result = syncDenoConfigs(rootDirectory, { check });
    if (check) {
      if (result.mismatches.length === 0) {
        console.log('deno.json files in sync');
        return 0;
      }
      for (const mismatch of result.mismatches) {
        console.error(
          `${mismatch.file}: ${mismatch.field} is ${describe(mismatch.actual)}, package.json has ${describe(mismatch.expected)}`,
        );
      }
      return 1;
    }
    if (result.changedFiles.length === 0) {
      console.log('deno.json files already in sync');
    }
    for (const file of result.changedFiles) {
      console.log(`updated ${file}`);
    }
    return 0;
  } catch (error) {
    if (error instanceof DenoConfigSyncError) {
      console.error(`error: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

process.exitCode = main(process.argv.slice(2));
