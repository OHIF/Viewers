import { execa } from 'execa';
import fs from 'fs/promises';
import glob from 'glob';
import path from 'path';
import semver from 'semver';

import { PUBLISH_DIRS } from './scripts/workspace-packages.mjs';

const MAX_RETRIES = 3;
const RETRY_DELAY = 10000; // 10 seconds

// Until create-ohif has a stable release, move its `latest` dist-tag to each
// new master beta, so plain `pnpm create ohif` scaffolds the current beta
// rather than the first version ever published (a registry gives a new
// package's first version `latest` even when it is published with --tag
// beta, and later --tag beta publishes leave it there). Only moves `latest`
// forward, and only while it is a prerelease: once a release/* branch
// publishes a stable version this does nothing, and can be removed.
// Never throws, so a tagging problem can't trigger a publish retry.
async function promoteLatestUntilStable(name, version) {
  try {
    const { stdout } = await execa('npm', ['view', name, 'dist-tags.latest']);
    const latest = stdout.trim();
    if (latest && !(semver.prerelease(latest) && semver.gt(version, latest))) {
      console.log(`Leaving ${name}@latest at ${latest}`);
      return;
    }
    await execa('npm', ['dist-tag', 'add', `${name}@${version}`, 'latest']);
    console.log(`Moved ${name}@latest to ${version}`);
  } catch (error) {
    console.error(`Could not update ${name}@latest: ${error}`);
  }
}

async function run() {
  const { stdout: branchName } = await execa('git', ['rev-parse', '--abbrev-ref', 'HEAD']);

  // The published packages. The list, and the reasons for what is on it, live
  // in scripts/workspace-packages.mjs.
  const packages = PUBLISH_DIRS;

  const rootDir = process.cwd();

  for (const packagePathPattern of packages) {
    const matchingDirectories = glob.sync(packagePathPattern, { cwd: rootDir });

    for (const packageDirectory of matchingDirectories) {
      try {
        // change back to the root directory
        process.chdir(rootDir);

        const packageJsonPath = path.join(packageDirectory, 'package.json');

        const packageJsonContent = JSON.parse(await fs.readFile(packageJsonPath, 'utf8'));

        if (packageJsonContent.private) {
          console.log(`Skipping private package at ${packageDirectory}`);
          continue;
        }

        // move to package directory
        process.chdir(packageDirectory);

        let retries = 0;
        while (retries < MAX_RETRIES) {
          try {
            console.log(`Tying to publishing package at ${packageDirectory}`);
            // Use `pnpm publish` (not npm) so the workspace:* specifiers on our
            // internal @ohif/* deps are rewritten to the exact version in the
            // published tarball. npm would publish the literal "workspace:*",
            // which npm/yarn consumers cannot resolve. --no-git-checks because
            // the bump commit/tag is created in CI on a possibly-detached ref.
            // pnpm is also required because publishConfig field overrides
            // (main/module/types/exports) are a pnpm-only feature; npm publish
            // would ship the src-pointing dev manifest.
            const publishArgs = ['publish', '--no-git-checks'];

            if (branchName === 'master') {
              publishArgs.push('--tag', 'beta');
            }

            await execa('pnpm', publishArgs);
            console.log(`Successfully published package at ${packageDirectory}`);

            if (branchName === 'master' && packageJsonContent.name === 'create-ohif') {
              await promoteLatestUntilStable(packageJsonContent.name, packageJsonContent.version);
            }
            break;
          } catch (error) {
            retries++;
            console.error(
              `Failed to publish package at ${packageDirectory} with error ${error}, retrying... (${retries}/${MAX_RETRIES})`
            );
            await new Promise(resolve => setTimeout(resolve, RETRY_DELAY));
          }
        }
      } catch (error) {
        console.error(`An error occurred while processing ${packageDirectory}: ${error}`);
      } finally {
        process.chdir(rootDir); // Ensure we always move back to the root directory
      }
    }
  }

  console.log('Finished');
}

run().catch(err => {
  console.error('Error encountered during package publish:', err);
  process.exit(1);
});
