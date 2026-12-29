import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  POLL_SECONDS,
  chooseImageAction,
  detectImageAction,
  dockerHubHoldsImage,
  readReleasedCommit,
  tagIsOnRemote,
  waitForTag,
} from './wait-for-release-tag.mjs';

const VERSION = '3.14.0-beta.132';
const TAG = `v${VERSION}`;
// The commit the pipeline runs for, and the commit of another merge.
const THIS_MERGE = 'a'.repeat(40);
const OTHER_MERGE = 'b'.repeat(40);

// Facts for a release of this merge whose image Docker Hub lacks. Each test
// changes only what it is about.
const released = facts => ({
  version: VERSION,
  commit: THIS_MERGE,
  releasedCommit: THIS_MERGE,
  hubHoldsImage: false,
  ...facts,
});

test('the release of this commit, with no image yet, is built', () => {
  assert.equal(chooseImageAction(released()).action, 'build');
});

test('the release of another commit is skipped, and the reason names both commits', () => {
  const { action, reason } = chooseImageAction(released({ releasedCommit: OTHER_MERGE }));
  assert.equal(action, 'skip');
  assert.match(reason, new RegExp(`release of ${OTHER_MERGE}, not of ${THIS_MERGE}`));
});

test('a tag on a commit without a parent is skipped', () => {
  assert.equal(chooseImageAction(released({ releasedCommit: undefined })).action, 'skip');
});

test('an image that Docker Hub holds already is skipped, and the reason names it', () => {
  const { action, reason } = chooseImageAction(released({ hubHoldsImage: true }));
  assert.equal(action, 'skip');
  assert.match(reason, /ohif\/app:v3\.14\.0-beta\.132/);
});

// --- The wait ---

const quiet = () => {};

/** GitHub, where the tag is there from the given look on. 1 is the first look. */
function tagThereFromLook(look) {
  let looks = 0;
  return () => ++looks >= look;
}

/** A sleep that takes no time, and keeps how long each one was asked to be. */
function sleepRecorder() {
  const sleeps = [];
  return { sleeps, sleep: async ms => sleeps.push(ms) };
}

test('a tag that is there at the first look is not waited for', async () => {
  const { sleeps, sleep } = sleepRecorder();
  await waitForTag(TAG, { tagIsPushed: tagThereFromLook(1), sleep, log: quiet });
  assert.deepEqual(sleeps, []);
});

test('a tag that appears at the third look is waited for twice', async () => {
  const { sleeps, sleep } = sleepRecorder();
  await waitForTag(TAG, { tagIsPushed: tagThereFromLook(3), sleep, log: quiet });
  assert.deepEqual(sleeps, [POLL_SECONDS * 1000, POLL_SECONDS * 1000]);
});

test('no tag within the time limit is an error that names the tag and the limit', async () => {
  const { sleeps, sleep } = sleepRecorder();
  await assert.rejects(
    waitForTag(TAG, { tagIsPushed: () => false, minutes: 2, sleep, log: quiet }),
    /No tag v3\.14\.0-beta\.132 on GitHub after 2 minute\(s\)/
  );
  assert.equal(sleeps.length, (2 * 60) / POLL_SECONDS);
});

/** A wait of one minute in which the tag never appears. */
const waitWithoutTag = () =>
  waitForTag(TAG, { tagIsPushed: () => false, minutes: 1, sleep: async () => {}, log: quiet });

test('the error for no tag says to run the job again after a release that failed', async () => {
  await assert.rejects(
    waitWithoutTag(),
    /\(1\) It failed before the push: once the tag is there, run this job again\./
  );
});

test('the error for no tag says to approve the release on GitHub first', async () => {
  await assert.rejects(
    waitWithoutTag(),
    /\(2\) It waits for an approval, as a release of a release\/\* branch does: approve the release on GitHub, then run this job again\./
  );
});

test('the error for no tag says the job stays red after a recover', async () => {
  await assert.rejects(
    waitWithoutTag(),
    /\(3\) It published an earlier version that npm lacked, and took no new one: this job stays red, and nothing needs to be done\./
  );
});

test('a look that fails counts as no tag yet, and the wait goes on', async () => {
  const laterLooks = tagThereFromLook(2);
  let looks = 0;
  const tagIsPushed = () => {
    if (++looks === 1) {
      throw new Error('could not resolve host');
    }
    return laterLooks();
  };
  const lines = [];
  await waitForTag(TAG, { tagIsPushed, sleep: async () => {}, log: line => lines.push(line) });
  assert.match(lines[0], /Could not ask GitHub for the tag v3\.14\.0-beta\.132: could not resolve/);
});

test('every look without the tag writes a line, so CircleCI sees the step is alive', async () => {
  const lines = [];
  await waitForTag(TAG, {
    tagIsPushed: tagThereFromLook(3),
    sleep: async () => {},
    log: line => lines.push(line),
  });
  assert.equal(lines.filter(line => line.startsWith('No tag')).length, 2);
});

// --- Docker Hub ---

/** Docker Hub, which gives every request the same answer. It keeps the URLs. */
function dockerHubAnswering(status) {
  const urls = [];
  const fetch = async url => {
    urls.push(url);
    return { status };
  };
  return { urls, fetch };
}

test('Docker Hub answering 200 holds the image', async () => {
  const { urls, fetch } = dockerHubAnswering(200);
  assert.equal(await dockerHubHoldsImage('ohif/app', TAG, { fetch }), true);
  assert.deepEqual(urls, ['https://hub.docker.com/v2/repositories/ohif/app/tags/v3.14.0-beta.132']);
});

test('Docker Hub answering 404 lacks the image', async () => {
  const { fetch } = dockerHubAnswering(404);
  assert.equal(await dockerHubHoldsImage('ohif/app', TAG, { fetch }), false);
});

test('any other answer of Docker Hub is asked again, then thrown', async () => {
  const { urls, fetch } = dockerHubAnswering(429);
  const lines = [];
  await assert.rejects(
    dockerHubHoldsImage('ohif/app', TAG, {
      fetch,
      retries: 3,
      retryDelayMs: 0,
      log: line => lines.push(line),
    }),
    /Cannot tell whether Docker Hub holds ohif\/app:v3\.14\.0-beta\.132: Docker Hub answered 429/
  );
  assert.equal(urls.length, 3);
  assert.deepEqual(lines, [
    'Could not ask Docker Hub, try 1 of 3: Docker Hub answered 429.',
    'Could not ask Docker Hub, try 2 of 3: Docker Hub answered 429.',
    'Could not ask Docker Hub, try 3 of 3: Docker Hub answered 429.',
  ]);
});

test('Docker Hub is asked five times before the script gives up', async () => {
  const { urls, fetch } = dockerHubAnswering(503);
  await assert.rejects(
    dockerHubHoldsImage('ohif/app', TAG, { fetch, retryDelayMs: 0, log: quiet }),
    /Docker Hub answered 503/
  );
  assert.equal(urls.length, 5);
});

// --- git ---

function runGit(repoDir, ...args) {
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.com'];
  return execFileSync('git', [...identity, ...args], {
    cwd: repoDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

/** Commits one change, and returns the id of the commit. */
function commitChange(repoDir, subject) {
  fs.writeFileSync(path.join(repoDir, 'change.txt'), subject);
  runGit(repoDir, 'add', '--all');
  runGit(repoDir, 'commit', '--quiet', '--no-gpg-sign', '--message', subject);
  return runGit(repoDir, 'rev-parse', 'HEAD');
}

/** A repository that stands for GitHub, with one merge on it. */
function githubWithOneMerge(t) {
  const githubDir = tempDir(t, 'ohif-wait-github-');
  runGit(githubDir, 'init', '--quiet');
  const merge = commitChange(githubDir, 'fix(viewport): keep the zoom on resize (#6500)');
  return { githubDir, merge };
}

/** The checkout of a pipeline: a clone of GitHub as it is at this moment. */
function checkoutOfPipeline(t, githubDir) {
  const checkoutDir = tempDir(t, 'ohif-wait-checkout-');
  runGit(checkoutDir, 'clone', '--quiet', githubDir, '.');
  return checkoutDir;
}

/** What the release workflow pushes: the version commit on the tip, and its tag. */
function releaseTip(githubDir) {
  commitChange(githubDir, `chore(version): Update package versions to ${VERSION} [skip ci]`);
  runGit(githubDir, 'tag', '--no-sign', TAG);
}

test('a tag is not on GitHub before the release, and is there after it', t => {
  const { githubDir } = githubWithOneMerge(t);
  const checkoutDir = checkoutOfPipeline(t, githubDir);
  assert.equal(tagIsOnRemote(githubDir, TAG, checkoutDir), false);

  releaseTip(githubDir);
  assert.equal(tagIsOnRemote(githubDir, TAG, checkoutDir), true);
});

test('the tag of a release names the merge it released', t => {
  const { githubDir, merge } = githubWithOneMerge(t);
  const checkoutDir = checkoutOfPipeline(t, githubDir);
  releaseTip(githubDir);

  assert.equal(readReleasedCommit(githubDir, TAG, checkoutDir), merge);
});

test('reading the tag makes no local tag in the checkout', t => {
  const { githubDir } = githubWithOneMerge(t);
  const checkoutDir = checkoutOfPipeline(t, githubDir);
  releaseTip(githubDir);

  readReleasedCommit(githubDir, TAG, checkoutDir);
  assert.equal(runGit(checkoutDir, 'tag', '--list'), '');
});

// --- The whole decision ---

const noWaiting = { sleep: async () => {}, log: quiet };

test('a merge that was released, with no image yet, is built', async t => {
  const { githubDir, merge } = githubWithOneMerge(t);
  const checkoutDir = checkoutOfPipeline(t, githubDir);
  releaseTip(githubDir);

  const { action } = await detectImageAction({
    version: VERSION,
    commit: merge,
    remote: githubDir,
    rootDir: checkoutDir,
    fetch: dockerHubAnswering(404).fetch,
    ...noWaiting,
  });
  assert.equal(action, 'build');
});

test('a second merge landed first: the pipeline of the first merge is skipped', async t => {
  const { githubDir, merge: firstMerge } = githubWithOneMerge(t);
  const checkoutDir = checkoutOfPipeline(t, githubDir);
  commitChange(githubDir, 'feat(toolbar): a second change (#6501)');
  releaseTip(githubDir);

  const { action } = await detectImageAction({
    version: VERSION,
    commit: firstMerge,
    remote: githubDir,
    rootDir: checkoutDir,
    fetch: dockerHubAnswering(404).fetch,
    ...noWaiting,
  });
  assert.equal(action, 'skip');
});

test('a pipeline that is run again, after its images were pushed, is skipped', async t => {
  const { githubDir, merge } = githubWithOneMerge(t);
  const checkoutDir = checkoutOfPipeline(t, githubDir);
  releaseTip(githubDir);

  const { action } = await detectImageAction({
    version: VERSION,
    commit: merge,
    remote: githubDir,
    rootDir: checkoutDir,
    fetch: dockerHubAnswering(200).fetch,
    ...noWaiting,
  });
  assert.equal(action, 'skip');
});

test('no images are built when Docker Hub cannot be asked', async t => {
  const { githubDir, merge } = githubWithOneMerge(t);
  const checkoutDir = checkoutOfPipeline(t, githubDir);
  releaseTip(githubDir);

  const decision = detectImageAction({
    version: VERSION,
    commit: merge,
    remote: githubDir,
    rootDir: checkoutDir,
    fetch: dockerHubAnswering(503).fetch,
    retryDelayMs: 0,
    ...noWaiting,
  });

  await assert.rejects(decision, ({ message }) => {
    assert.match(message, /Cannot tell whether Docker Hub holds ohif\/app:v3\.14\.0-beta\.132/);
    assert.match(message, /Docker Hub answered 503\./);
    assert.match(message, /So no images are built: Docker Hub may hold them already\./);
    assert.match(message, /Run this job again\.$/);
    return true;
  });
});

test('Docker Hub is not asked about the release of another commit', async t => {
  const { githubDir, merge: firstMerge } = githubWithOneMerge(t);
  const checkoutDir = checkoutOfPipeline(t, githubDir);
  commitChange(githubDir, 'feat(toolbar): a second change (#6501)');
  releaseTip(githubDir);

  // A Docker Hub that cannot be asked stops nothing here.
  const dockerHub = dockerHubAnswering(503);
  const { action } = await detectImageAction({
    version: VERSION,
    commit: firstMerge,
    remote: githubDir,
    rootDir: checkoutDir,
    fetch: dockerHub.fetch,
    ...noWaiting,
  });

  assert.equal(action, 'skip');
  assert.deepEqual(dockerHub.urls, []);
});

test('a version that is not a version is refused before any wait', async () => {
  await assert.rejects(
    detectImageAction({ version: 'beta.132', commit: THIS_MERGE }),
    /"beta\.132" is not a version/
  );
});

test('a short commit id is refused, because it would never match', async () => {
  await assert.rejects(
    detectImageAction({ version: VERSION, commit: 'a1b2c3d' }),
    /"a1b2c3d" is not the full id of a commit/
  );
});
