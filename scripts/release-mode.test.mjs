import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { VERSION_COMMIT_SUBJECT, chooseReleaseMode, detectReleaseMode } from './release-mode.mjs';
import { PUBLISH_DIRS, PUBLISH_DIRS_FILE, readPublishablePackages } from './workspace-packages.mjs';

const versionCommit = version => `${VERSION_COMMIT_SUBJECT} to ${version} [skip ci]`;

// Facts for a branch whose carried version npm holds in full. Each test
// changes only what it is about.
const master = facts => ({
  branch: 'master',
  carriedVersion: '3.14.0-beta.118',
  versionTxt: '3.14.0-beta.118',
  headSubject: 'fix(viewport): keep the zoom on resize (#6500)',
  missing: [],
  ...facts,
});
const release = facts => ({
  branch: 'release/3.13',
  carriedVersion: '3.13.16',
  versionTxt: '3.13.16',
  headSubject: versionCommit('3.13.16'),
  missing: [],
  ...facts,
});

test('master: a merge after the last beta is a release', () => {
  assert.equal(chooseReleaseMode(master()).mode, 'release');
});

test('master: a tip that is the version commit, with npm complete, is nothing to do', () => {
  const facts = master({ headSubject: versionCommit('3.14.0-beta.118') });
  assert.equal(chooseReleaseMode(facts).mode, 'none');
});

test('master: a version npm lacks is a recover, on a version commit', () => {
  const facts = master({
    headSubject: versionCommit('3.14.0-beta.118'),
    missing: ['@ohif/app@3.14.0-beta.118'],
  });
  const { mode, reason } = chooseReleaseMode(facts);
  assert.equal(mode, 'recover');
  assert.match(reason, /@ohif\/app@3\.14\.0-beta\.118/);
});

test('master: a version npm lacks is a recover even when a new merge landed', () => {
  // The merge must not take a new version on top of one npm never received.
  const facts = master({ missing: ['@ohif/core@3.14.0-beta.118', '@ohif/app@3.14.0-beta.118'] });
  assert.equal(chooseReleaseMode(facts).mode, 'recover');
});

test('release/*: a merge that leaves version.txt alone is nothing to do', () => {
  const facts = release({ headSubject: 'fix(Calendar): readable date filter colors (#6229)' });
  assert.equal(chooseReleaseMode(facts).mode, 'none');
});

test('release/*: version.txt naming a new version is a release', () => {
  const facts = release({ versionTxt: '3.13.17\n', headSubject: 'chore(release): 3.13.17' });
  const { mode, reason } = chooseReleaseMode(facts);
  assert.equal(mode, 'release');
  assert.match(reason, /3\.13\.17/);
});

test('release/*: the first stable version after a beta is a release', () => {
  const facts = release({
    branch: 'release/3.14',
    carriedVersion: '3.14.0-beta.130',
    versionTxt: '3.14.0',
    headSubject: 'chore(release): 3.14.0',
  });
  assert.equal(chooseReleaseMode(facts).mode, 'release');
});

test('release/*: a version npm lacks is a recover, even when version.txt moved on', () => {
  const facts = release({ versionTxt: '3.13.17', missing: ['@ohif/core@3.13.16'] });
  assert.equal(chooseReleaseMode(facts).mode, 'recover');
});

test('release/*: a lower version in version.txt is an error', () => {
  assert.throws(() => chooseReleaseMode(release({ versionTxt: '3.13.9' })), /lower than 3\.13\.16/);
});

test('release/*: text that is not a version in version.txt is an error', () => {
  assert.throws(() => chooseReleaseMode(release({ versionTxt: 'next' })), /not a version/);
});

test('release/*: a prerelease in version.txt is an error', () => {
  // It would be pushed and tagged, and then refused under the "latest" dist-tag.
  assert.throws(
    () => chooseReleaseMode(release({ versionTxt: '3.13.17-rc.1' })),
    /3\.13\.17-rc\.1, which is a prerelease/
  );
});

test('release/*: a new branch that still carries a beta is nothing to do', () => {
  // release/3.14 as it is cut from master, before version.txt is set to 3.14.0.
  const facts = release({
    branch: 'release/3.14',
    carriedVersion: '3.14.0-beta.130',
    versionTxt: '3.14.0-beta.130',
    headSubject: versionCommit('3.14.0-beta.130'),
  });
  assert.equal(chooseReleaseMode(facts).mode, 'none');
});

test('any other branch is an error', () => {
  assert.throws(
    () => chooseReleaseMode(master({ branch: 'feat/some-branch' })),
    /master and release\/\* only/
  );
});

// The tests below run detectReleaseMode on a small git repository in a temp
// folder, so git reads real commits. No test reaches npm: `fetch` is replaced.
//
// Every test tells the same story, and changes one thing in it:
// 1. 3.14.0-beta.122 is released. Its commit is the one the tag names.
// 2. A later merge changes which packages are published. It adds one package,
//    or it removes one.
// 3. A run asks for the mode.
//
// The tip publishes the list of this checkout, PUBLISH_DIRS: detectReleaseMode
// reads that list, and the package.json files of the repository it is given.
// So the package the story adds is one of the list, its last, and the package
// it removes is one the list does not hold, which the story invents.

const CARRIED_VERSION = '3.14.0-beta.122';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADDED_DIR = PUBLISH_DIRS[PUBLISH_DIRS.length - 1];
const ADDED_NAME = readPublishablePackages(repoRoot).find(pkg => pkg.dir === ADDED_DIR).name;
const REMOVED_DIR = 'extensions/retired';
const REMOVED_NAME = '@ohif/extension-retired';

// What a reason or an error says of the package the story adds, and of the one
// it removes.
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CARRIED = escapeRegExp(CARRIED_VERSION);
const ADDED = escapeRegExp(ADDED_NAME);
const REMOVED = escapeRegExp(REMOVED_NAME);
const NEW_PACKAGE_REASON = new RegExp(`The new package\\(s\\) not part of ${CARRIED}: ${ADDED}\\.`);
const REMOVED_PACKAGE_REASON = new RegExp(
  `The package\\(s\\) no longer published: ${REMOVED}@${CARRIED}\\.`
);
const REMOVED_PACKAGE_LACKING = new RegExp(`: ${REMOVED}@${CARRIED}\\.`);
const REMOVED_PACKAGE_STOPS = new RegExp(`that master no longer publishes: ${REMOVED}@`);

function runGit(repoDir, ...args) {
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.com'];
  return execFileSync('git', [...identity, ...args], {
    cwd: repoDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** Commits every file of the repository, and returns the id of the commit. */
function commitAll(repoDir, subject) {
  runGit(repoDir, 'add', '--all');
  runGit(repoDir, 'commit', '--quiet', '--no-gpg-sign', '--message', subject);
  return runGit(repoDir, 'rev-parse', 'HEAD');
}

/** Writes the package.json of one package folder, such as platform/core. */
function writePackageJson(repoDir, packageDir, fields) {
  const name =
    packageDir === ADDED_DIR
      ? ADDED_NAME
      : packageDir === REMOVED_DIR
        ? REMOVED_NAME
        : `@ohif/${path.basename(packageDir)}`;
  fs.mkdirSync(path.join(repoDir, packageDir), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, packageDir, 'package.json'),
    JSON.stringify({ name, ...fields }, null, 2)
  );
}

/** Writes the list of published packages, scripts/publish-dirs.json. */
function writePublishDirs(repoDir, dirs) {
  fs.mkdirSync(path.dirname(path.join(repoDir, PUBLISH_DIRS_FILE)), { recursive: true });
  fs.writeFileSync(path.join(repoDir, PUBLISH_DIRS_FILE), JSON.stringify(dirs, null, 2));
}

/**
 * Step 1 of the story: a repository with one commit, the release of
 * 3.14.0-beta.122. It holds every published package at that version.
 * The package the story adds, ADDED_DIR, is the one that varies. `added`
 * says what the commit holds of it:
 *   'published'  its package.json, like the others
 *   'private'    its package.json, with `private: true`
 *   'unlisted'   its package.json, like the others, while the list of what
 *                the commit publishes does not name it
 *   'absent'     nothing
 *
 * With `removed: 'published'` the commit also publishes REMOVED_DIR, one
 * package more than the tip publishes.
 *
 * The commit holds the list of what it publishes, scripts/publish-dirs.json.
 * `listFile: false` leaves that file out, as in a commit from before it
 * existed.
 *
 * Returns the folder of the repository, and the id of the commit.
 */
function releasedRepo(t, { added, removed = 'absent', listFile = true }) {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-release-mode-'));
  t.after(() => fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 3 }));
  runGit(repoDir, 'init', '--quiet');

  fs.writeFileSync(path.join(repoDir, 'version.txt'), CARRIED_VERSION);
  const publishedDirs = PUBLISH_DIRS.filter(dir => dir !== ADDED_DIR);
  if (added === 'published') {
    publishedDirs.push(ADDED_DIR);
  } else if (added === 'private') {
    writePackageJson(repoDir, ADDED_DIR, { version: CARRIED_VERSION, private: true });
  } else if (added === 'unlisted') {
    writePackageJson(repoDir, ADDED_DIR, { version: CARRIED_VERSION });
  }
  if (removed === 'published') {
    publishedDirs.push(REMOVED_DIR);
  }
  for (const packageDir of publishedDirs) {
    writePackageJson(repoDir, packageDir, { version: CARRIED_VERSION });
  }
  if (listFile) {
    writePublishDirs(repoDir, publishedDirs);
  }

  const tagCommit = commitAll(repoDir, versionCommit(CARRIED_VERSION));
  return { repoDir, tagCommit };
}

/** Step 2 of the story: the merge that adds a package to the list. */
function mergeAddition(repoDir, version = CARRIED_VERSION) {
  writePackageJson(repoDir, ADDED_DIR, { version });
  writePublishDirs(repoDir, PUBLISH_DIRS);
  commitAll(repoDir, 'feat(release): publish one more package (#6600)');
}

/** Step 2 of the story: the merge that removes a package from the list. */
function mergeRemoval(repoDir) {
  writePackageJson(repoDir, REMOVED_DIR, { version: CARRIED_VERSION, private: true });
  writePublishDirs(repoDir, PUBLISH_DIRS);
  commitAll(repoDir, 'chore(release): stop publishing one package (#6601)');
}

/** A stand-in for npm. It holds every package but the named ones. */
function npmWithout(...names) {
  return async url => {
    // The URL spells @ohif/core as @ohif%2Fcore.
    const isLacking = names.some(name => decodeURIComponent(url).includes(`/${name}/`));
    return { status: isLacking ? 404 : 200 };
  };
}

test('without the commit of the tag, a new package reads as a publish that failed', async t => {
  const { repoDir } = releasedRepo(t, { added: 'private' });
  mergeAddition(repoDir);

  const { mode } = await detectReleaseMode(repoDir, {
    branch: 'master',
    fetch: npmWithout(ADDED_NAME),
  });

  assert.equal(mode, 'recover');
});

test('a package that was private at the tag is new, and is no reason to recover', async t => {
  const { repoDir, tagCommit } = releasedRepo(t, { added: 'private' });
  mergeAddition(repoDir);

  const { mode, reason } = await detectReleaseMode(repoDir, {
    branch: 'master',
    tagCommit,
    fetch: npmWithout(ADDED_NAME),
  });

  assert.equal(mode, 'release');
  assert.match(reason, NEW_PACKAGE_REASON);
});

test('a package folder that the tag lacks is new, whatever version it holds', async t => {
  const { repoDir, tagCommit } = releasedRepo(t, { added: 'absent' });
  mergeAddition(repoDir, '0.0.1');

  const { mode, reason } = await detectReleaseMode(repoDir, {
    branch: 'master',
    tagCommit,
    fetch: npmWithout(ADDED_NAME),
  });

  assert.equal(mode, 'release');
  assert.match(reason, NEW_PACKAGE_REASON);
});

test('a package that the tag held, and did not list, is new', async t => {
  const { repoDir, tagCommit } = releasedRepo(t, { added: 'unlisted' });
  mergeAddition(repoDir);

  const { mode, reason } = await detectReleaseMode(repoDir, {
    branch: 'master',
    tagCommit,
    fetch: npmWithout(ADDED_NAME),
  });

  assert.equal(mode, 'release');
  assert.match(reason, NEW_PACKAGE_REASON);
});

test('a package of the tag that npm lacks is a recover', async t => {
  const { repoDir, tagCommit } = releasedRepo(t, { added: 'published' });

  const { mode, reason } = await detectReleaseMode(repoDir, {
    branch: 'master',
    tagCommit,
    fetch: npmWithout('@ohif/core'),
  });

  assert.equal(mode, 'recover');
  assert.match(
    reason,
    /npm lacks 1 package\(s\) of 3\.14\.0-beta\.122.*: @ohif\/core@3\.14\.0-beta\.122\./
  );
});

test('a recover with a new package beside it stops the run, and says what to do', async t => {
  const { repoDir, tagCommit } = releasedRepo(t, { added: 'private' });
  mergeAddition(repoDir);

  const run = detectReleaseMode(repoDir, {
    branch: 'master',
    tagCommit,
    fetch: npmWithout(ADDED_NAME, '@ohif/core'),
  });

  await assert.rejects(run, ({ message }) => {
    assert.match(message, /npm lacks 1 package\(s\) of 3\.14\.0-beta\.122: @ohif\/core@/);
    assert.match(message, NEW_PACKAGE_REASON);
    assert.match(message, /revert the change that added the new package\(s\)/);
    return true;
  });
});

test('a removed package that npm holds is named in the reason, and stops nothing', async t => {
  const { repoDir, tagCommit } = releasedRepo(t, {
    added: 'published',
    removed: 'published',
  });
  mergeRemoval(repoDir);

  const { mode, reason } = await detectReleaseMode(repoDir, {
    branch: 'master',
    tagCommit,
    fetch: npmWithout(),
  });

  assert.equal(mode, 'release');
  assert.match(reason, REMOVED_PACKAGE_REASON);
});

test('a tag from before the list was a file is not checked for removed packages', async t => {
  const { repoDir, tagCommit } = releasedRepo(t, {
    added: 'published',
    removed: 'published',
    listFile: false,
  });
  mergeRemoval(repoDir);

  const { mode, reason } = await detectReleaseMode(repoDir, {
    branch: 'master',
    tagCommit,
    fetch: npmWithout(REMOVED_NAME),
  });

  assert.equal(mode, 'release');
  assert.doesNotMatch(reason, /no longer published/);
});

test('a removed package that npm lacks stops the run, and says what to do', async t => {
  const { repoDir, tagCommit } = releasedRepo(t, {
    added: 'published',
    removed: 'published',
  });
  mergeRemoval(repoDir);

  const run = detectReleaseMode(repoDir, {
    branch: 'master',
    tagCommit,
    fetch: npmWithout(REMOVED_NAME),
  });

  await assert.rejects(run, ({ message }) => {
    assert.match(message, /npm lacks 1 package\(s\) that master no longer publishes: /);
    assert.match(message, REMOVED_PACKAGE_LACKING);
    assert.match(message, /revert the change that removed the package\(s\)/);
    return true;
  });
});

test('a removed package that npm lacks stops the run, also when a recover is needed', async t => {
  const { repoDir, tagCommit } = releasedRepo(t, {
    added: 'published',
    removed: 'published',
  });
  mergeRemoval(repoDir);

  const run = detectReleaseMode(repoDir, {
    branch: 'master',
    tagCommit,
    fetch: npmWithout(REMOVED_NAME, '@ohif/core'),
  });

  await assert.rejects(run, REMOVED_PACKAGE_STOPS);
});

test('a commit that git cannot read stops the run', async t => {
  const { repoDir } = releasedRepo(t, { added: 'private' });
  mergeAddition(repoDir);

  const run = detectReleaseMode(repoDir, {
    branch: 'master',
    tagCommit: '0000000000000000000000000000000000000001',
    fetch: npmWithout(),
  });

  await assert.rejects(run, /git ls-tree/);
});
