/**
 * Uploads the packed packages of a release to npm.
 *
 *   node publish-package.mjs --tarballs <folder> --tag <beta|latest> [--dry-run]
 *
 * The folder comes from scripts/pack-packages.mjs: one tarball per published
 * package, and the list that names them. `pnpm pack` made the tarballs, so each
 * already holds the manifest that npm should get: exact versions in place of
 * workspace:* references, and the publishConfig overrides applied. This script
 * uploads them as they are. It neither installs nor builds.
 *
 * For each package, in the order of PUBLISH_DIRS:
 * - npm holds this version already: skip it. So a release that stopped halfway
 *   can run again, and it uploads only what is missing.
 * - Otherwise upload the tarball with `pnpm publish`.
 * - npm refuses the upload as a duplicate: it holds the version. npm can take
 *   minutes to list a version it has received, so the question before the
 *   upload can say "not held" of a version that is. The refusal comes from
 *   the part of npm that holds the versions, and it is final.
 *
 * Every package is tried, also after one fails, so one broken package does not
 * hide the state of the others. The script then names every failure and exits
 * with an error.
 *
 * --dry-run goes through the same steps, and uploads nothing.
 *
 * It uses only what Node ships with.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { readPackedPackages, runPnpm } from './scripts/pack-packages.mjs';
import { compareVersions, isPrerelease } from './scripts/version-utils.mjs';
import {
  getDistTags,
  isPublished,
  readPublishablePackages,
} from './scripts/workspace-packages.mjs';

const MAX_ATTEMPTS = 3;
// The time between two attempts. Before each new attempt the script asks npm
// whether it holds the version, and npm can take a moment to show a version it
// has just received. The wait gives npm that time.
const RETRY_DELAY_MS = 30_000;

/**
 * Packages whose `latest` dist-tag follows the betas until they have a stable
 * release. create-ohif has had no stable release yet, so plain
 * `pnpm create ohif` would otherwise scaffold the first version ever published:
 * a registry gives a new package's first version `latest`, and later
 * `--tag beta` publishes leave it there.
 */
const LATEST_FOLLOWS_BETA = ['create-ohif'];

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// A workflow run shows these as annotations. Elsewhere they are plain lines.
function annotate(kind, message) {
  console.error(process.env.GITHUB_ACTIONS ? `::${kind}::${message}` : `${kind}: ${message}`);
}

/**
 * The dist-tags a release may use. npm accepts any word as a tag, so a mistyped
 * one would publish every package under a new tag, and leave `beta` or `latest`
 * on the version before.
 */
const RELEASE_TAGS = ['beta', 'latest'];

/**
 * Stops a release that would give a version the wrong dist-tag.
 *
 * The tag must be one of RELEASE_TAGS, and it must fit the version:
 * - `latest` is what a plain `npm install` takes, so it holds stable versions
 *   only, such as 3.13.17.
 * - `beta` holds prereleases only, such as 3.14.0-beta.119. A stable version
 *   under `beta` would leave `latest` on the version before it.
 */
export function checkTag(tag, version) {
  if (!RELEASE_TAGS.includes(tag)) {
    throw new Error(
      `"${tag}" is not a dist-tag of a release. Pass --tag ${RELEASE_TAGS.join(' or --tag ')}.`
    );
  }
  if (tag === 'latest' && isPrerelease(version)) {
    throw new Error(`${version} is a prerelease, and must not take the "latest" dist-tag.`);
  }
  if (tag !== 'latest' && !isPrerelease(version)) {
    throw new Error(
      `${version} is a stable version, and takes the "latest" dist-tag, not "${tag}".`
    );
  }
}

/**
 * True when `latest` should move to `version`: only forward, and only while
 * `latest` is a prerelease. Once a stable version holds `latest`, it stays.
 */
export function shouldPromoteLatest(currentLatest, version) {
  if (!currentLatest) {
    return true;
  }
  return isPrerelease(currentLatest) && compareVersions(version, currentLatest) > 0;
}

/**
 * The dist-tag of the line a version belongs to: `latest-3.13` for 3.13.20.
 */
export function lineTag(version) {
  const [major, minor] = version.split('.');
  return `latest-${major}.${minor}`;
}

/**
 * The dist-tag a version takes: the one the release asks for, unless that is
 * `latest` and npm's `latest` is a higher stable version already.
 *
 * `latest` is what a plain `npm install` takes, so it must point at the newest
 * line. A patch of an older line, such as 3.13.20 once 3.14.0 is out, must not
 * take it: that version goes under the tag of its line, `latest-3.13`, and
 * `latest` stays where it is. Nothing else moves: a beta keeps `beta`, and a
 * stable version keeps `latest` while `latest` is lower, or a prerelease, as
 * it is for a package's first stable release.
 */
export function chooseTag(tag, version, currentLatest) {
  if (tag !== 'latest' || !currentLatest || isPrerelease(currentLatest)) {
    return tag;
  }
  return compareVersions(currentLatest, version) > 0 ? lineTag(version) : tag;
}

/**
 * The arguments of `pnpm publish` for one tarball.
 *
 * - --no-git-checks: pnpm would otherwise refuse any branch but master or main.
 * - --provenance: every upload must carry provenance. Without the flag, pnpm
 *   decides by itself whether to add it, and an upload can succeed without it.
 *   With the flag, an upload that cannot carry provenance fails.
 * - A dry run uploads nothing, and the job that runs it holds no identity
 *   token to make provenance from. So it does not ask for provenance.
 */
export function pnpmPublishArgs(tarballPath, { tag, dryRun }) {
  const args = ['publish', tarballPath, '--tag', tag, '--access', 'public', '--no-git-checks'];
  args.push(dryRun ? '--dry-run' : '--provenance');
  return args;
}

/**
 * True when npm refused an upload because it holds the version already.
 *
 * What pnpm printed on 2026-12-09, for an upload of a version npm held:
 *
 *   Error: ERR_PNPM_FAILED_TO_PUBLISH
 *
 *     × Failed to publish package create-ohif@3.14.0-beta.132 (status 403 Forbidden):
 *     {"success":false,"error":"You cannot publish over the previously published versions: 3.14.0-beta.132."}
 *
 * The sentence is npm's. An older registry answers 409 with the code
 * EPUBLISHCONFLICT instead; both are taken.
 */
export function isVersionConflict(message) {
  const text = String(message ?? '');
  return (
    /cannot publish over (the )?previously published version/i.test(text) ||
    text.includes('EPUBLISHCONFLICT')
  );
}

function pnpmPublish(tarballPath, { tag, dryRun, rootDir }) {
  // What pnpm prints is kept, and printed once pnpm is done, which takes
  // seconds: so the error of a failed upload carries npm's answer, which
  // isVersionConflict reads.
  const output = runPnpm(pnpmPublishArgs(tarballPath, { tag, dryRun }), { cwd: rootDir });
  if (output.trim()) {
    console.log(output.trim());
  }
}

async function promoteLatest(name, version, { dryRun, rootDir }) {
  const { latest } = await getDistTags(name);
  if (!shouldPromoteLatest(latest, version)) {
    console.log(`Leaving ${name}@latest at ${latest}.`);
    return;
  }
  if (dryRun) {
    console.log(`Dry run: would move ${name}@latest from ${latest} to ${version}.`);
    return;
  }
  runPnpm(['dist-tag', 'add', `${name}@${version}`, 'latest'], { cwd: rootDir, capture: false });
  console.log(`Moved ${name}@latest to ${version}.`);
}

/**
 * Uploads the tarballs of `tarballsDir` that npm does not hold yet.
 *
 * @param {object} options
 * @param {string} options.tarballsDir The folder pack-packages.mjs wrote.
 * @param {string} options.tag The dist-tag for this release.
 * @param {boolean} [options.dryRun]
 * @param {string} [options.rootDir] The repository root.
 * @param {object} [options.deps] The steps that reach npm. Tests replace them.
 * @returns {Promise<{ published: string[], skipped: string[], failed: string[] }>}
 *   `name@version` of each package, by what happened to it.
 */
export async function publishPackages({
  tarballsDir,
  tag,
  dryRun = false,
  rootDir = process.cwd(),
  deps = {},
}) {
  const {
    publish = pnpmPublish,
    published = isPublished,
    promote = promoteLatest,
    distTags = getDistTags,
    sleep = wait,
  } = deps;

  // Reads the list, and checks each tarball against its checksum.
  const list = readPackedPackages(tarballsDir);
  checkTag(tag, list.version);

  // The workspace says what a release holds. Each of its published packages
  // needs a tarball, of the version the workspace carries.
  const tarballByName = new Map(list.packages.map(tarball => [tarball.name, tarball]));
  const queue = readPublishablePackages(rootDir).map(pkg => {
    const tarball = tarballByName.get(pkg.name);
    if (!tarball) {
      throw new Error(`${pkg.name} has no tarball in ${path.resolve(tarballsDir)}.`);
    }
    if (tarball.version !== pkg.version) {
      throw new Error(
        `The tarball of ${pkg.name} is ${tarball.version}, but the workspace carries ${pkg.version}.`
      );
    }
    return tarball;
  });

  const result = { published: [], skipped: [], failed: [] };

  for (const { name, version, path: tarballPath } of queue) {
    const id = `${name}@${version}`;
    try {
      if (await published(name, version)) {
        console.log(`Skipping ${id}: npm holds it already.`);
        result.skipped.push(id);
        continue;
      }

      // A stable version asks npm, for each package, where `latest` points:
      // a patch of an older line must leave `latest` on the newer line. A
      // package whose answer cannot be read is not uploaded under a guess.
      let packageTag = tag;
      if (tag === 'latest') {
        const { latest } = await distTags(name);
        packageTag = chooseTag(tag, version, latest);
        if (packageTag !== 'latest') {
          annotate(
            'notice',
            `${name}@${latest} holds "latest", above ${version}: ${id} takes "${packageTag}", ` +
              'and "latest" stays.'
          );
        }
      }

      console.log(
        `${dryRun ? 'Dry run: publishing' : 'Publishing'} ${id} with the "${packageTag}" tag...`
      );
      let outcome = 'published';
      for (let attempt = 1; ; attempt++) {
        try {
          publish(tarballPath, { tag: packageTag, dryRun, rootDir });
          break;
        } catch (error) {
          // npm refused a version it holds. On the first attempt, it held the
          // version before this run, and had not listed it yet. After a failed
          // attempt, it is that upload, whose answer was lost.
          if (!dryRun && isVersionConflict(error.message)) {
            console.log(`npm holds ${id} already: it refused the upload as a duplicate.`);
            if (attempt === 1) {
              outcome = 'skipped';
            }
            break;
          }
          // An upload can reach npm and its answer get lost. Ask npm before the
          // next attempt: when npm lists the version, no upload is needed. When
          // npm cannot be asked, go on as if it lacks the version. npm refuses
          // a version it holds, so another attempt does no harm.
          let npmHoldsIt = false;
          if (!dryRun) {
            try {
              npmHoldsIt = await published(name, version);
            } catch (checkError) {
              console.error(`Could not ask npm whether it holds ${id}: ${checkError.message}`);
            }
          }
          if (npmHoldsIt) {
            break;
          }
          if (attempt === MAX_ATTEMPTS) {
            throw error;
          }
          console.error(`Attempt ${attempt} of ${MAX_ATTEMPTS} failed for ${id}: ${error.message}`);
          await sleep(RETRY_DELAY_MS);
        }
      }
      result[outcome].push(id);
    } catch (error) {
      annotate('error', `Failed to publish ${id}: ${error.message}`);
      result.failed.push(id);
    }
  }

  // A dist-tag that did not move is a warning, and not a failed release: the
  // packages are on npm, and the next beta moves the tag.
  if (tag !== 'latest') {
    for (const { name, version } of queue) {
      if (LATEST_FOLLOWS_BETA.includes(name) && !result.failed.includes(`${name}@${version}`)) {
        try {
          await promote(name, version, { dryRun, rootDir });
        } catch (error) {
          annotate('warning', `Could not move ${name}@latest to ${version}: ${error.message}`);
        }
      }
    }
  }

  return result;
}

// Runs only when this file is the script, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({
      options: {
        tarballs: { type: 'string' },
        tag: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
      },
    });
    if (!values.tarballs) {
      throw new Error('Name the folder of tarballs: --tarballs <folder>');
    }

    const { published, skipped, failed } = await publishPackages({
      tarballsDir: values.tarballs,
      tag: values.tag,
      dryRun: values['dry-run'],
    });

    const label = values['dry-run'] ? 'Would publish' : 'Published';
    console.log(`${label}: ${published.length ? published.join(', ') : 'none'}`);
    console.log(`Skipped: ${skipped.length ? skipped.join(', ') : 'none'}`);
    if (failed.length) {
      annotate(
        'error',
        `${failed.length} package(s) did not reach npm: ${failed.join(', ')}. ` +
          'Run the release again: it publishes what is missing.'
      );
      process.exit(1);
    }
    console.log('Finished');
  } catch (error) {
    annotate('error', `Error encountered during package publish: ${error.message}`);
    process.exit(1);
  }
}
