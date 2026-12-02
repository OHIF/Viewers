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
 * Like workspace-packages.mjs, this uses only what Node ships with.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { compareVersions, isPrerelease, isVersion } from './version-utils.mjs';
import { findUnpublished, readPublishablePackages } from './workspace-packages.mjs';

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

/** Reads the facts from the checkout and from npm, then decides. */
export async function detectReleaseMode(rootDir = process.cwd(), options = {}) {
  const packages = readPublishablePackages(rootDir);
  const versions = [...new Set(packages.map(pkg => pkg.version))];
  if (versions.length !== 1) {
    throw new Error(
      `The published packages carry more than one version: ${versions.join(', ')}. ` +
        'A release gives every package the same version.'
    );
  }

  return chooseReleaseMode({
    // A workflow run names its branch. Outside one, ask git.
    branch:
      options.branch ??
      process.env.GITHUB_REF_NAME ??
      git(rootDir, 'rev-parse', '--abbrev-ref', 'HEAD'),
    carriedVersion: versions[0],
    versionTxt: fs.readFileSync(path.join(rootDir, 'version.txt'), 'utf8'),
    headSubject: git(rootDir, 'log', '-1', '--format=%s'),
    missing: await findUnpublished(packages, options),
  });
}

// Runs only when this file is the script, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: { branch: { type: 'string' } } });
    const { mode, reason } = await detectReleaseMode(process.cwd(), { branch: values.branch });
    console.error(reason);
    console.log(mode);
  } catch (error) {
    console.error(`Could not choose the release mode: ${error.message}`);
    process.exit(1);
  }
}
