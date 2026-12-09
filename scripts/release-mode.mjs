/**
 * Decides what a release run does, and writes one word to stdout:
 *
 *   release  Take a new version, and publish it.
 *   recover  Publish the version the branch already carries. Take no new one.
 *   none     Nothing to do.
 *
 * Two terms, shared with the release workflow of Cornerstone3D:
 * - "The version the branch carries" is the version in the package.json files
 *   of the branch.
 * - "To take a new version" is to work out the next version number, write it
 *   into every package.json, and commit and tag it.
 *
 * The reason goes to stderr, so a workflow can capture the mode alone:
 *   MODE="$(node scripts/release-mode.mjs)"
 *
 * --branch names the branch to decide for:
 *   node scripts/release-mode.mjs --branch master
 * Without it, the branch is the one the workflow run is for, or the one that
 * is checked out. A run for a pull request has no such branch, so it names the
 * branch the pull request would merge into.
 *
 * The rules, in order:
 *
 * 1. npm lacks a package at the version the branch carries: `recover`.
 *    A release pushes its version commit and tag before it publishes, so a
 *    publish that failed leaves a tagged version that npm does not hold. A new
 *    version on top of that one would leave the first as a tag npm never
 *    receives, and every later run would do the same. So while npm lacks the
 *    carried version, the only thing to do is to publish it.
 * 2. Something new waits for a release: `release`.
 *    - master: the tip is not a version commit, so it carries changes that no
 *      beta holds yet.
 *    - release/*: version.txt names a version that the packages do not carry
 *      yet. A stable version is set by hand, in the pull request. A
 *      prerelease there, such as 3.13.17-rc.1, is an error: see below.
 * 3. Otherwise: `none`. This is a merge to release/* that left version.txt
 *    alone, or a manual run on a tip that is already released.
 *
 * A new package
 *
 * Rule 1 asks npm for every published package at the carried version. There
 * are two reasons npm can lack one, and they need opposite answers:
 * - A publish failed. The package is part of the carried version: `recover`.
 * - The package is new: a change added it to PUBLISH_DIRS after the carried
 *   version was released. It was never part of that version, and no publish
 *   failed. A recover would build the commit of the tag, which has no such
 *   package, and could never publish it.
 *
 * The tag of the carried version tells the two apart. --tag-commit names the
 * commit of that tag, such as the commit of v3.14.0-beta.122:
 *   node scripts/release-mode.mjs --tag-commit 69691fd1c68d2f7add70454d224c661cb8b6d3fe
 * A package counts as new when that commit:
 * - does not hold it,
 * - holds it as private, or
 * - does not name it in its list of published packages,
 *   scripts/publish-dirs.json. A release packs what the list names, so the
 *   package was not part of that version, whatever its package.json says.
 *   A commit from before the list existed has no list, and then the first
 *   two cases decide.
 *
 * A new package is left out of rule 1, and out of the check that every
 * package carries one version. It is published with the next version that is
 * released, which the release writes into its package.json.
 *
 * One case is an error: a version waits to be recovered, and a package was
 * added before the recover ran. The recover builds the commit of the tag,
 * which lacks the new package, so it could not finish. The error says how to
 * repair it: revert the change that added the package, and merge it again
 * after the recover.
 *
 * Without --tag-commit no package counts as new, so a doubt never turns a
 * recover into a release.
 *
 * A removed package
 *
 * The opposite case: a change took a package off the list of published
 * packages, scripts/publish-dirs.json, after the carried version was tagged.
 * A folder that was renamed counts as removed too. Rule 1 no longer asks npm
 * for the package, and no run publishes it: every run publishes the packages
 * of the tip.
 *
 * With --tag-commit, the script compares the list of the tip with the copy
 * of that file in the commit of the tag, and asks npm for each package that
 * only the commit of the tag lists:
 * - npm holds it at the carried version. Nothing is lost, and the reason says
 *   which package is no longer published.
 * - npm lacks it, because its publish failed. The carried version would stay
 *   on npm without that package, and nothing would say so. This is an error,
 *   whatever the mode. It says how to repair it: revert the change that
 *   removed the package, and merge it again after the recover.
 *
 * A tag from before publish-dirs.json existed has no copy to compare, and
 * then no package counts as removed.
 *
 * Like workspace-packages.mjs, this uses only what Node ships with.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { compareVersions, isPrerelease, isVersion } from './version-utils.mjs';
import {
  PUBLISH_DIRS_FILE,
  findUnpublished,
  readPublishablePackages,
} from './workspace-packages.mjs';

/** The subject publish-version.mjs gives every version commit. */
export const VERSION_COMMIT_SUBJECT = 'chore(version): Update package versions';

/**
 * The decision itself, from facts the caller gathered.
 *
 * @param {object} facts
 * @param {string} facts.branch The branch the run is for.
 * @param {string} facts.carriedVersion The version in the package.json files.
 * @param {string} facts.versionTxt The content of version.txt.
 * @param {string} facts.headSubject The subject of the tip commit.
 * @param {string[]} facts.missing `name@version` of each package npm lacks at
 *   the carried version.
 * @returns {{ mode: 'release' | 'recover' | 'none', reason: string }}
 */
export function chooseReleaseMode({ branch, carriedVersion, versionTxt, headSubject, missing }) {
  const isMaster = branch === 'master';
  const isReleaseBranch = branch.startsWith('release/');
  if (!isMaster && !isReleaseBranch) {
    throw new Error(`Releases run for master and release/* only, not for "${branch}".`);
  }

  if (missing.length) {
    return {
      mode: 'recover',
      reason:
        `npm lacks ${missing.length} package(s) of ${carriedVersion}, the version that ` +
        `${branch} carries: ${missing.join(', ')}. This run publishes that version, and takes ` +
        'no new one.',
    };
  }

  if (isMaster) {
    if (headSubject.startsWith(VERSION_COMMIT_SUBJECT)) {
      return {
        mode: 'none',
        reason: `The tip of master is the version commit of ${carriedVersion}, and npm holds it.`,
      };
    }
    return {
      mode: 'release',
      reason: `master carries changes after ${carriedVersion}, so this run takes the next beta.`,
    };
  }

  const target = versionTxt.trim();
  if (target === carriedVersion) {
    return {
      mode: 'none',
      reason: `version.txt still names ${carriedVersion}, which npm holds. Nothing to release.`,
    };
  }
  if (!isVersion(target)) {
    throw new Error(`version.txt holds "${target}", which is not a version.`);
  }
  // A release/* branch publishes under the "latest" dist-tag, and
  // publish-package.mjs refuses a prerelease there. That refusal comes after
  // the version commit and the tag are pushed, and it would come again in
  // every recover. So the run stops here, before anything is pushed.
  if (isPrerelease(target)) {
    throw new Error(
      `version.txt names ${target}, which is a prerelease. ${branch} releases stable versions ` +
        'only, such as 3.13.17: they take the "latest" dist-tag on npm.'
    );
  }
  if (compareVersions(target, carriedVersion) < 0) {
    throw new Error(
      `version.txt names ${target}, which is lower than ${carriedVersion}, the version that ` +
        `${branch} carries. A release moves the version forward.`
    );
  }
  return {
    mode: 'release',
    reason: `version.txt names ${target}, and ${branch} carries ${carriedVersion}.`,
  };
}

function git(rootDir, ...args) {
  return execFileSync('git', args, { cwd: rootDir, encoding: 'utf8' }).trim();
}

/**
 * The package.json that `tagCommit` holds for the package of `dir`, parsed.
 * Undefined when the commit has none.
 *
 * The commit must be in the checkout. git fails for one it cannot read, and
 * that stops the run.
 */
function readTagManifest(rootDir, tagCommit, dir) {
  const manifestPath = `${dir}/package.json`;
  // ls-tree prints nothing for a file the commit lacks, and does not fail.
  if (!git(rootDir, 'ls-tree', tagCommit, '--', manifestPath)) {
    return undefined;
  }
  return JSON.parse(git(rootDir, 'show', `${tagCommit}:${manifestPath}`));
}

/**
 * The folders that `tagCommit` publishes: its copy of the list of published
 * packages, read with git. Undefined for a commit from before the list was a
 * file of its own.
 */
function readTagPublishDirs(rootDir, tagCommit) {
  // ls-tree prints nothing for a file the commit lacks, and does not fail.
  if (!git(rootDir, 'ls-tree', tagCommit, '--', PUBLISH_DIRS_FILE)) {
    return undefined;
  }
  return JSON.parse(git(rootDir, 'show', `${tagCommit}:${PUBLISH_DIRS_FILE}`));
}

/**
 * True when `tagCommit` holds the package of `dir` as a published one: its
 * list names the folder, and its package.json is there and is not private.
 * `tagDirs` is that list. Without one, the package.json decides alone.
 */
function tagHoldsPackage(rootDir, tagCommit, dir, tagDirs) {
  if (tagDirs && !tagDirs.includes(dir)) {
    return false;
  }
  const manifest = readTagManifest(rootDir, tagCommit, dir);
  return Boolean(manifest) && !manifest.private;
}

/**
 * The packages that `tagCommit` publishes and the tip does not, as
 * `{ name, version }`. `tagDirs` and `tipDirs` name the folders that each of
 * the two publishes.
 */
function findRemovedPackages(rootDir, tagCommit, tagDirs, tipDirs) {
  return tagDirs
    .filter(dir => !tipDirs.includes(dir))
    .map(dir => {
      const { name, version } = readTagManifest(rootDir, tagCommit, dir);
      return { name, version };
    });
}

/**
 * Reads the facts from the checkout and from npm, then decides.
 *
 * @param {string} [rootDir] The repository root.
 * @param {object} [options]
 * @param {string} [options.branch] The branch to decide for.
 * @param {string} [options.tagCommit] The commit of the carried version's tag.
 *   See "A new package" and "A removed package" at the top of this file.
 * @param {typeof fetch} [options.fetch] Reaches npm. Tests replace it.
 */
export async function detectReleaseMode(rootDir = process.cwd(), options = {}) {
  const { tagCommit } = options;
  const published = readPublishablePackages(rootDir);
  // The list of the tag's commit. There is none without --tag-commit, and none
  // for a commit from before the list was a file of its own.
  const tagDirs = tagCommit ? readTagPublishDirs(rootDir, tagCommit) : undefined;
  const newPackages = tagCommit
    ? published.filter(pkg => !tagHoldsPackage(rootDir, tagCommit, pkg.dir, tagDirs))
    : [];
  // The packages of the carried version.
  const packages = published.filter(pkg => !newPackages.includes(pkg));
  if (!packages.length) {
    throw new Error(
      `The commit ${tagCommit} publishes none of the packages, so it is not the commit of a ` +
        'release, and the version that the branch carries cannot be read.'
    );
  }

  const versions = [...new Set(packages.map(pkg => pkg.version))];
  if (versions.length !== 1) {
    throw new Error(
      `The published packages carry more than one version: ${versions.join(', ')}. ` +
        'A release gives every package the same version.'
    );
  }

  const carriedVersion = versions[0];
  // A workflow run names its branch. Outside one, ask git.
  const branch =
    options.branch ??
    process.env.GITHUB_REF_NAME ??
    git(rootDir, 'rev-parse', '--abbrev-ref', 'HEAD');
  const missing = await findUnpublished(packages, options);
  const result = chooseReleaseMode({
    branch,
    carriedVersion,
    versionTxt: fs.readFileSync(path.join(rootDir, 'version.txt'), 'utf8'),
    headSubject: git(rootDir, 'log', '-1', '--format=%s'),
    missing,
  });

  // See "A removed package" at the top of this file. Without a list of the
  // tag's commit, no package counts as removed.
  const tipDirs = published.map(pkg => pkg.dir);
  const removed = tagDirs ? findRemovedPackages(rootDir, tagCommit, tagDirs, tipDirs) : [];
  if (removed.length) {
    const lost = await findUnpublished(removed, options);
    if (lost.length) {
      throw new Error(
        `npm lacks ${lost.length} package(s) that ${branch} no longer publishes: ` +
          `${lost.join(', ')}. A change removed the package(s) from the published ones before ` +
          'npm held that version of them, and no run publishes a package that was removed. To ' +
          'finish: revert the change that removed the package(s). The run for that merge ' +
          `recovers ${carriedVersion}. Then merge the change again.`
      );
    }
    const removedNames = removed.map(pkg => `${pkg.name}@${pkg.version}`).join(', ');
    result.reason +=
      ` The package(s) no longer published: ${removedNames}. ` +
      'npm holds that version of each, so nothing is lost.';
  }

  if (!newPackages.length) {
    return result;
  }

  const names = newPackages.map(pkg => pkg.name).join(', ');
  const newNames = `The new package(s) not part of ${carriedVersion}: ${names}.`;
  // A recover builds the commit of the tag, which has no new package, and
  // publish-package.mjs wants a tarball for every published package of the
  // tip. So this recover could not finish. The run stops here, before a build,
  // and says how to repair it.
  if (result.mode === 'recover') {
    throw new Error(
      `npm lacks ${missing.length} package(s) of ${carriedVersion}: ${missing.join(', ')}. ` +
        `That version must be recovered first, and a recover cannot publish a new package. ` +
        `${newNames} To finish: revert the change that added the new package(s). The run for ` +
        `that merge recovers ${carriedVersion}. Then merge the change again.`
    );
  }
  result.reason +=
    ` ${newNames} ` + 'Each new package is published with the next version that is released.';
  return result;
}

// Runs only when this file is the script, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({
      options: { branch: { type: 'string' }, 'tag-commit': { type: 'string' } },
    });
    const { mode, reason } = await detectReleaseMode(process.cwd(), {
      branch: values.branch,
      tagCommit: values['tag-commit'],
    });
    console.error(reason);
    console.log(mode);
  } catch (error) {
    console.error(`Could not choose the release mode: ${error.message}`);
    process.exit(1);
  }
}
