import process from 'node:process';
import {
  createMatrix,
  fetchPublishedVersions,
  FrameworkVersionsError,
  pinFramework,
  verifyInstalled,
} from './framework-versions.ts';

const usage = `usage: framework-version.ts list
       framework-version.ts pin <package> <version>
       framework-version.ts verify <package> <version>`;

async function main(argumentList: readonly string[]): Promise<number> {
  const [command, packageDirectory, version] = argumentList;
  try {
    if (command === 'list' && argumentList.length === 1) {
      console.log(JSON.stringify(await createMatrix(process.cwd(), fetchPublishedVersions)));
      return 0;
    }
    if (packageDirectory !== undefined && version !== undefined && argumentList.length === 3) {
      if (command === 'pin') {
        pinFramework(process.cwd(), packageDirectory, version);
        return 0;
      }
      if (command === 'verify') {
        verifyInstalled(process.cwd(), packageDirectory, version);
        return 0;
      }
    }
    console.error(usage);
    return 2;
  } catch (error) {
    if (error instanceof FrameworkVersionsError) {
      console.error(`error: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

process.exitCode = await main(process.argv.slice(2));
