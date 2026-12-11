/**
 * Gives every workspace package the version of this release, then makes the
 * version commit and its tag.
 *
 *   node publish-version.mjs                 Set the versions, commit and tag.
 *   node publish-version.mjs --no-commit     Set the versions only.
 *   node publish-version.mjs --version 3.14.0-beta.119
 *                                            Use this version, not version.txt.
 *
 * The version comes from version.txt, which version.mjs writes, unless
 * --version names one.
 *
 * This script does not push. The release workflow pushes the commit and the tag
 * together, in one atomic push, so the branch never carries a version commit
 * that no tag names.
 *
 * It uses only what Node ships with, so the job that pushes can run it without
 * installing the workspace's dependencies.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { VERSION_COMMIT_SUBJECT } from './scripts/release-mode.mjs';
import { isVersion } from './scripts/version-utils.mjs';
import { readWorkspacePackages } from './scripts/workspace-packages.mjs';

/** The message of the version commit. release-mode.mjs recognizes it by its start. */
export function versionCommitMessage(version) {
  return `${VERSION_COMMIT_SUBJECT} to ${version} [skip ci]`;
}

function writeManifestVersion(manifestPath, version) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  // Only the package's own version moves. Internal @ohif/* references stay as
  // workspace:* in the committed manifests (and therefore in the lockfile,
  // which records them as links), so pnpm-lock.yaml never drifts on a version
  // bump and frozen installs keep working. pnpm rewrites workspace:* to the
  // exact version in the published tarball only.
  manifest.version = version;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
}

/**
 * Writes the version into every workspace package, private ones included, so
 * all versions stay in lockstep, and into the root package.json.
 *
 * version.txt is written only when it does not name this version already. In
 * the usual run the version was read from version.txt, so the file is left
 * alone. With --version it is brought into line. Either way it is one of the
 * files of the version commit.
 *
 * @returns {string[]} The files of the version commit, relative to `rootDir`.
 */
export function setVersions(version, rootDir = process.cwd()) {
  if (!isVersion(version)) {
    throw new Error(`"${version}" is not a version.`);
  }

  const files = [];
  for (const { dir } of readWorkspacePackages(rootDir)) {
    const file = `${dir}/package.json`;
    writeManifestVersion(path.join(rootDir, file), version);
    files.push(file);
  }

  writeManifestVersion(path.join(rootDir, 'package.json'), version);
  files.push('package.json');

  // version.txt holds the version of this release. The viewer build reads it as
  // its version (process.env.VERSION_NUMBER, shown in the About dialog), so it
  // is committed with the package.json files: a build from the release tag, or
  // from a checkout, then reports the version it was tagged with. It is
  // rewritten only when it names another version.
  const versionTxt = path.join(rootDir, 'version.txt');
  const current = fs.existsSync(versionTxt) ? fs.readFileSync(versionTxt, 'utf8') : '';
  if (current.trim() !== version) {
    fs.writeFileSync(versionTxt, version);
  }
  files.push('version.txt');

  return files;
}

/**
 * Commits the given files as the version commit, and tags it `v<version>`.
 *
 * Only those files are committed, so the commit holds exactly the version bump
 * and never sweeps in other changes or generated files of the worktree. A file
 * that was staged before stays staged.
 *
 * @returns {string} The name of the tag.
 */
export function commitAndTag(version, files, rootDir = process.cwd()) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const tag = `v${version}`;

  // An existing tag means this version was released before. Moving the tag
  // would point it at a commit that npm's packages were not built from.
  if (git('tag', '--list', tag).trim()) {
    throw new Error(`The tag ${tag} exists already. A release never moves a tag.`);
  }

  git('add', '--', ...files);
  git('commit', '--only', '-m', versionCommitMessage(version), '--', ...files);
  git('tag', tag);
  return tag;
}

// Runs only when this file is the script, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({
      options: {
        'no-commit': { type: 'boolean', default: false },
        version: { type: 'string' },
      },
    });
    const version = (values.version ?? fs.readFileSync('version.txt', 'utf8')).trim();

    const files = setVersions(version);
    console.log(`Set ${files.length - 2} packages, package.json and version.txt to ${version}.`);

    if (values['no-commit']) {
      console.log('Left uncommitted (--no-commit).');
    } else {
      const tag = commitAndTag(version, files);
      console.log(`Committed and tagged ${tag}. Nothing is pushed.`);
    }
  } catch (error) {
    console.error(`Error encountered during version bump: ${error.message}`);
    process.exit(1);
  }
}
