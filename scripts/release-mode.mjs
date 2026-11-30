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
 *      yet. A stable version is set by hand, in the pull request.
 * 3. Otherwise: `none`. This is a merge to release/* that left version.txt
 *    alone, or a manual run on a tip that is already released.
 *
 * Like workspace-packages.mjs, this uses only what Node ships with.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { findUnpublished, readPublishablePackages } from './workspace-packages.mjs';

/** The subject publish-version.mjs gives every version commit. */
export const VERSION_COMMIT_SUBJECT = 'chore(version): Update package versions';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function parseVersion(version) {
  const match = SEMVER.exec(version);
  if (!match) {
    return undefined;
  }
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/** True for text that is a version, such as '3.14.0' or '3.14.0-beta.118'. */
export function isVersion(text) {
  return parseVersion(text) !== undefined;
}

/**
 * Compares two versions by the semver rules: negative when `a` is lower,
 * positive when it is higher, 0 when they are equal.
 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) {
    throw new Error(`Cannot compare the versions "${a}" and "${b}".`);
  }
  for (let i = 0; i < 3; i++) {
    if (left.numbers[i] !== right.numbers[i]) {
      return left.numbers[i] - right.numbers[i];
    }
  }
  // A version with a prerelease part is lower than the same version without one.
  const leftIsPrerelease = left.prerelease.length > 0;
  const rightIsPrerelease = right.prerelease.length > 0;
  if (leftIsPrerelease !== rightIsPrerelease) {
    return leftIsPrerelease ? -1 : 1;
  }
  if (!leftIsPrerelease) {
    return 0; // Neither has one, so the versions are equal.
  }
  // Both have one. Compare the parts in turn: '3.14.0-beta.9' against '3.14.0-beta.10'.
  for (let i = 0; i < Math.max(left.prerelease.length, right.prerelease.length); i++) {
    const [l, r] = [left.prerelease[i], right.prerelease[i]];
    if (l === r) {
      continue;
    }
    // One ran out of parts, and the shorter one is lower: '3.14.0-beta.10' is
    // lower than '3.14.0-beta.10.1'.
    if (l === undefined || r === undefined) {
      return l === undefined ? -1 : 1;
    }
    const [lNumeric, rNumeric] = [/^\d+$/.test(l), /^\d+$/.test(r)];
    // Two numbers compare as numbers: '3.14.0-beta.9' is lower than '3.14.0-beta.10'.
    if (lNumeric && rNumeric) {
      return Number(l) - Number(r);
    }
    // A number is lower than a word: '3.14.0-alpha.1' is lower than '3.14.0-alpha.beta'.
    if (lNumeric !== rNumeric) {
      return lNumeric ? -1 : 1;
    }
    // Two words compare alphabetically: '3.14.0-alpha.1' is lower than '3.14.0-beta.1'.
    return l < r ? -1 : 1;
  }
  return 0;
}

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
  if (!parseVersion(target)) {
    throw new Error(`version.txt holds "${target}", which is not a version.`);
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
  detectReleaseMode()
    .then(({ mode, reason }) => {
      console.error(reason);
      console.log(mode);
    })
    .catch(error => {
      console.error(`Could not choose the release mode: ${error.message}`);
      process.exit(1);
    });
}
