/**
 * Waits for the tag of a release, then says whether this pipeline builds the
 * Docker images of that release. Writes one word to stdout:
 *
 *   build  The release of this commit is tagged. Build its images.
 *   skip   This pipeline builds no images.
 *
 * The reason goes to stderr, so a pipeline can capture the word alone:
 *   ACTION="$(node scripts/wait-for-release-tag.mjs --version 3.14.0-beta.132 --commit <id>)"
 *
 * Why it waits
 *
 * A merge starts two things at once. The release workflow on GitHub,
 * .github/workflows/release.yml, takes the new version and publishes it to
 * npm. CircleCI builds the Docker images. The release workflow pushes the
 * version commit and its tag, such as v3.14.0-beta.132, before it publishes.
 * So the tag says that the version was taken, and this script waits for it.
 *
 * --version names the version this pipeline expects: the one version.mjs wrote
 * to version.txt. --commit names the commit the pipeline runs for, by its full
 * id of 40 characters.
 *
 * The rules, in order:
 *
 * 1. No tag appears within the time limit: an error, and no images.
 *    The release workflow failed before its push, or it waits for an approval,
 *    or it published an earlier version that npm lacked and took no new one.
 * 2. The tag is the release of another commit: `skip`.
 *    A version commit sits directly on the commit it releases, so the parent
 *    of the tag's commit names that commit. When two changes land close
 *    together, one release carries both, and it is the release of the later
 *    one. The pipeline of that commit builds the images. On release/*, a merge
 *    that left version.txt alone finds the tag of the last release here.
 * 3. Docker Hub holds the image of this version already: `skip`.
 *    A pipeline that is run again would build the images again, and would
 *    move `latest-beta` or `latest` back to this version.
 *    When Docker Hub cannot be asked, that is an error, and no images are
 *    built: it may hold the image. The job is then run again.
 * 4. Otherwise: `build`.
 *
 * --minutes sets the time limit, 30 without it. --remote and --image name
 * another repository and another image than those of OHIF.
 *
 * Like workspace-packages.mjs, this uses only what Node ships with.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { isVersion } from './version-utils.mjs';

/** Where the release workflow pushes its tags. Reading them needs no login. */
export const GITHUB_REMOTE = 'https://github.com/OHIF/Viewers.git';
/** The image on Docker Hub. */
export const DOCKER_IMAGE = 'ohif/app';

const DOCKER_HUB = 'https://hub.docker.com/v2/repositories';
/** How long the tag is waited for, in minutes, without --minutes. */
const DEFAULT_MINUTES = 30;
/** The time between two looks for the tag. */
export const POLL_SECONDS = 30;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The decision itself, from facts the caller gathered.
 *
 * @param {object} facts
 * @param {string} facts.version The version this pipeline expects.
 * @param {string} facts.commit The commit this pipeline runs for.
 * @param {string} [facts.releasedCommit] The commit that the tag of the
 *   version released. Undefined when the tag's commit has no parent.
 * @param {boolean} [facts.hubHoldsImage] True when Docker Hub holds the image
 *   of the version. Not read when the tag is the release of another commit.
 * @param {string} [facts.image] The name of the image.
 * @returns {{ action: 'build' | 'skip', reason: string }}
 */
export function chooseImageAction({
  version,
  commit,
  releasedCommit,
  hubHoldsImage,
  image = DOCKER_IMAGE,
}) {
  const tag = `v${version}`;

  if (releasedCommit !== commit) {
    return {
      action: 'skip',
      reason:
        `The tag ${tag} is the release of ${releasedCommit ?? 'no commit'}, not of ${commit}. ` +
        'This pipeline builds no images: the pipeline of the released commit builds them.',
    };
  }

  if (hubHoldsImage) {
    return {
      action: 'skip',
      reason:
        `Docker Hub holds ${image}:${tag} already, so an earlier run of this pipeline built ` +
        'the images. This run builds none.',
    };
  }

  return {
    action: 'build',
    reason: `The tag ${tag} is the release of ${commit}, and Docker Hub lacks ${image}:${tag}.`,
  };
}

/**
 * Returns when `tagIsPushed` says the tag is there. Throws when the time limit
 * passes first.
 *
 * It writes a line for every look. CircleCI stops a step that writes nothing
 * for ten minutes.
 *
 * A look that fails, such as a network fault, counts as "not there yet".
 *
 * @param {string} tag Such as v3.14.0-beta.132.
 * @param {object} options
 * @param {() => boolean | Promise<boolean>} options.tagIsPushed Looks for the tag.
 * @param {number} [options.minutes] The time limit.
 * @param {(ms: number) => Promise<void>} [options.sleep] Tests replace it.
 * @param {(line: string) => void} [options.log]
 */
export async function waitForTag(tag, options) {
  const { tagIsPushed, minutes = DEFAULT_MINUTES, sleep = wait, log = console.error } = options;
  const limitSeconds = minutes * 60;

  for (let waitedSeconds = 0; ; waitedSeconds += POLL_SECONDS) {
    let pushed = false;
    try {
      pushed = await tagIsPushed();
    } catch (error) {
      log(`Could not ask GitHub for the tag ${tag}: ${error.message}`);
    }
    if (pushed) {
      log(`The tag ${tag} is on GitHub.`);
      return;
    }

    if (waitedSeconds >= limitSeconds) {
      throw new Error(
        `No tag ${tag} on GitHub after ${minutes} minute(s), so no images are built. The ` +
          'release workflow on GitHub pushes that tag when it takes the version. Its run for this ' +
          'commit says which of three things happened. (1) It failed before the push: once the ' +
          'tag is there, run this job again. (2) It waits for an approval, as a release of a ' +
          'release/* branch does: approve the release on GitHub, then run this job again. ' +
          '(3) It published an earlier version that npm lacked, and took no new one: this job ' +
          'stays red, and nothing needs to be done. This commit is released with the next ' +
          'release, and the pipeline of that release builds the images.'
      );
    }

    log(`No tag ${tag} yet. Waited ${Math.floor(waitedSeconds / 60)} of ${minutes} minute(s).`);
    await sleep(POLL_SECONDS * 1000);
  }
}

function git(rootDir, ...args) {
  return execFileSync('git', args, {
    cwd: rootDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    // git must fail, and not wait for someone to type a login.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

/** True when the repository at `remote` holds the tag. */
export function tagIsOnRemote(remote, tag, rootDir = process.cwd()) {
  return Boolean(git(rootDir, 'ls-remote', remote, `refs/tags/${tag}`));
}

/**
 * The commit that `tag` released: the parent of the tag's commit, which is the
 * version commit. Undefined when that commit has no parent.
 *
 * The tag's commit is fetched into the checkout at `rootDir`. No local tag is
 * made, and no branch moves.
 */
export function readReleasedCommit(remote, tag, rootDir = process.cwd()) {
  git(rootDir, 'fetch', '--quiet', '--no-tags', remote, `refs/tags/${tag}`);
  // One line: the id of the commit, then the id of each parent.
  const [, parent] = git(rootDir, 'rev-list', '--parents', '-n', '1', 'FETCH_HEAD').split(' ');
  return parent;
}

/**
 * True when Docker Hub holds the image under this tag, false when it does not.
 *
 * Docker Hub answers 404 for a tag it does not hold. Any other answer but 200
 * says nothing about the tag, so it is tried again and then thrown. Without
 * other options that is five tries, 30 seconds apart.
 *
 * @param {string} image Such as ohif/app.
 * @param {string} tag Such as v3.14.0-beta.132.
 * @param {object} [options]
 * @param {typeof fetch} [options.fetch] Reaches Docker Hub. Tests replace it.
 * @param {number} [options.retries] How many times Docker Hub is asked.
 * @param {number} [options.retryDelayMs] The time between two tries.
 * @param {(line: string) => void} [options.log]
 */
export async function dockerHubHoldsImage(image, tag, options = {}) {
  const {
    fetch: fetchImpl = fetch,
    retries = 5,
    retryDelayMs = 30_000,
    log = console.error,
  } = options;
  const url = `${DOCKER_HUB}/${image}/tags/${tag}`;
  let lastProblem;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
      if (response.status === 200) {
        return true;
      }
      if (response.status === 404) {
        return false;
      }
      lastProblem = `Docker Hub answered ${response.status}`;
    } catch (error) {
      lastProblem = error.message;
    }
    log(`Could not ask Docker Hub, try ${attempt} of ${retries}: ${lastProblem}.`);
    if (attempt < retries) {
      await wait(retryDelayMs);
    }
  }

  throw new Error(`Cannot tell whether Docker Hub holds ${image}:${tag}: ${lastProblem}.`);
}

/**
 * Waits for the tag, reads the facts from GitHub and from Docker Hub, then
 * decides.
 *
 * @param {object} options
 * @param {string} options.version The version this pipeline expects.
 * @param {string} options.commit The commit this pipeline runs for.
 * @param {string} [options.remote] The repository that receives the tag.
 * @param {string} [options.image] The name of the image.
 * @param {number} [options.minutes] The time limit of the wait.
 * @param {string} [options.rootDir] The checkout that git runs in.
 * @param {typeof fetch} [options.fetch] Reaches Docker Hub. Tests replace it.
 * @param {(ms: number) => Promise<void>} [options.sleep] Tests replace it.
 * @param {(line: string) => void} [options.log]
 */
export async function detectImageAction(options) {
  const {
    version,
    commit,
    remote = GITHUB_REMOTE,
    image = DOCKER_IMAGE,
    rootDir = process.cwd(),
  } = options;

  if (!isVersion(version)) {
    throw new Error(`"${version}" is not a version.`);
  }
  // The commit is compared with a full id, so a short one would never match.
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) {
    throw new Error(`"${commit}" is not the full id of a commit: 40 characters, 0-9 and a-f.`);
  }

  const tag = `v${version}`;
  await waitForTag(tag, { ...options, tagIsPushed: () => tagIsOnRemote(remote, tag, rootDir) });
  const releasedCommit = readReleasedCommit(remote, tag, rootDir);
  const facts = { version, commit, releasedCommit, image };

  // The release of another commit is skipped whatever Docker Hub holds, so
  // the decision is made here, and Docker Hub is not asked.
  if (releasedCommit !== commit) {
    return chooseImageAction(facts);
  }

  let hubHoldsImage;
  try {
    hubHoldsImage = await dockerHubHoldsImage(image, tag, options);
  } catch (error) {
    // Docker Hub may hold the image. Images that are built again would move
    // `latest-beta` or `latest` back to this version, so none are built.
    throw new Error(
      `${error.message} So no images are built: Docker Hub may hold them already. ` +
        'Run this job again.'
    );
  }

  return chooseImageAction({ ...facts, hubHoldsImage });
}

// Runs only when this file is the script, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({
      options: {
        version: { type: 'string' },
        commit: { type: 'string' },
        remote: { type: 'string' },
        image: { type: 'string' },
        minutes: { type: 'string' },
      },
    });
    const minutes = values.minutes === undefined ? undefined : Number(values.minutes);
    if (minutes !== undefined && !(minutes > 0)) {
      throw new Error(`--minutes takes a number above 0, not "${values.minutes}".`);
    }

    const { action, reason } = await detectImageAction({
      version: values.version,
      commit: values.commit,
      remote: values.remote,
      image: values.image,
      minutes,
    });
    console.error(reason);
    console.log(action);
  } catch (error) {
    console.error(`Could not decide about the Docker images: ${error.message}`);
    process.exit(1);
  }
}
