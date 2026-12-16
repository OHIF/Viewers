/**
 * The packages a release publishes to npm, and whether npm already holds a
 * given version of one.
 *
 * The release scripts share this file. It uses only what Node ships with, so
 * the job that publishes can run it without installing the workspace's
 * dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * The file that holds the list of published packages, from the root of the
 * repository. scripts/release-mode.mjs reads the copy of an older commit by
 * this path, to see which packages were added or removed since.
 */
export const PUBLISH_DIRS_FILE = 'scripts/publish-dirs.json';

/**
 * The directories of the published packages, read from publish-dirs.json.
 * That file is the only copy of the list: publish-package.mjs publishes from
 * it, and scripts/verify-tarballs.mjs checks it. The list is a file of its
 * own, and not a constant here, so that a script can read the list of another
 * commit without running the code of that commit.
 *
 * Tiered publish surface: only the published SDK packages (the @ohif/* contract
 * surface that third-party plugin authors compile and run against,
 * publishedSdkPackages in .rspack/pluginExternals.js), the prebuilt viewer and
 * the scaffolder go to npm. App-only extensions, modes and platform packages
 * are `private: true`, and are consumed through the git checkout or the
 * workspace template. publish-version.mjs still stamps EVERY workspace package,
 * private ones included, so the versions stay in lockstep. Only the publish set
 * is narrowed here.
 *
 * Two entries are not part of the SDK set:
 * - platform/app is @ohif/app, published as the prebuilt viewer: the built
 *   dist folder, served as-is with a deployment's own app-config.js. It sits
 *   outside the plugin contract.
 * - platform/create-ohif is the scaffolder, published tooling alongside the
 *   SDK set. It ships raw .mjs files and templates, with no dist UMD, so
 *   verify-tarballs.mjs lists it under PUBLISHED_TOOLING (allowed non-private,
 *   exempt from the SDK tarball assertions).
 *
 * Two checks keep the list honest:
 * - checkPublishListParity in scripts/verify-tarballs.mjs fails when the list
 *   and the SDK set drift in either direction.
 * - workspace-packages.test.mjs fails when the list and the `private` flags of
 *   the workspace disagree.
 *
 * The order is dependencies first, so a package never reaches npm before the
 * packages it depends on.
 *
 * To add a package to the list:
 * 1. Remove `private: true` from its package.json, and add its folder to
 *    publish-dirs.json, after the packages it depends on. The two checks above
 *    fail until the lists they compare agree. The version in its package.json
 *    does not matter: the release writes the new version into it.
 * 2. npm must hold the package before the merge, at any version, because a
 *    trusted publisher can only be set on a package that exists. For a name
 *    npm has never held, publish a first version by hand with `pnpm publish`.
 * 3. On npmjs.com, set the trusted publisher of the package as for the
 *    others: this repository, `release.yml` and the environment.
 * 4. Merge within two days. npm drops a trusted publisher that goes unused.
 *
 * The merge then releases the next version, with the new package in it.
 *
 * Add or remove a package only while no version waits to be recovered: the
 * latest Release run of the branch passed. scripts/release-mode.mjs says what
 * goes wrong otherwise, and stops the run when it does.
 */
export const PUBLISH_DIRS = JSON.parse(
  fs.readFileSync(new URL('./publish-dirs.json', import.meta.url), 'utf8')
);

/** The folders that hold workspace packages. */
export const PACKAGE_ROOTS = ['platform', 'extensions', 'modes'];

const REGISTRY = 'https://registry.npmjs.org';

function readManifest(rootDir, dir) {
  const manifestPath = path.join(rootDir, dir, 'package.json');
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return undefined;
    }
    throw new Error(`Cannot read ${manifestPath}: ${error.message}`);
  }
}

/**
 * Every workspace package under PACKAGE_ROOTS, private or not:
 * `{ dir, name, version, private }`.
 */
export function readWorkspacePackages(rootDir = process.cwd()) {
  const packages = [];
  for (const root of PACKAGE_ROOTS) {
    const rootPath = path.join(rootDir, root);
    if (!fs.existsSync(rootPath)) {
      continue;
    }
    for (const entry of fs.readdirSync(rootPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const dir = `${root}/${entry.name}`;
      const manifest = readManifest(rootDir, dir);
      if (manifest) {
        packages.push({
          dir,
          name: manifest.name,
          version: manifest.version,
          private: Boolean(manifest.private),
        });
      }
    }
  }
  return packages;
}

/**
 * The packages of this release, in publish order: `{ dir, name, version }`.
 *
 * A listed directory that is missing, or whose package is private, is an
 * error. Leaving it out instead would publish a release without that package
 * and report success.
 */
export function readPublishablePackages(rootDir = process.cwd()) {
  return PUBLISH_DIRS.map(dir => {
    const manifest = readManifest(rootDir, dir);
    if (!manifest) {
      throw new Error(`${dir} is in PUBLISH_DIRS but has no package.json.`);
    }
    if (manifest.private) {
      throw new Error(`${dir} (${manifest.name}) is in PUBLISH_DIRS but is private.`);
    }
    return { dir, name: manifest.name, version: manifest.version };
  });
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * One question to npm, asked again while the answer says nothing.
 *
 * A status in `answers` is an answer, and its response is returned. Any other
 * status (a 5xx, a rate limit), a timeout or a network fault says nothing, so
 * the question is asked again after a pause, and after the last attempt an
 * error is thrown whose message starts with `question`.
 *
 * @param {string} url
 * @param {object} options
 * @param {number[]} options.answers The statuses that are an answer.
 * @param {string} options.question What was asked, for the error message.
 * @param {string} [options.method]
 * @param {typeof fetch} [options.fetch]
 * @param {number} [options.retries]
 * @param {number} [options.retryDelayMs]
 */
async function askNpm(url, options) {
  const {
    answers,
    question,
    method = 'GET',
    fetch: fetchImpl = fetch,
    retries = 3,
    retryDelayMs = 5000,
  } = options;
  let lastProblem;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      // A time limit, so one stuck request cannot hold up the release.
      const response = await fetchImpl(url, { method, signal: AbortSignal.timeout(30_000) });
      if (answers.includes(response.status)) {
        return response;
      }
      lastProblem = `npm answered ${response.status}`;
    } catch (error) {
      lastProblem = error.message;
    }
    if (attempt < retries) {
      await wait(retryDelayMs);
    }
  }

  throw new Error(`${question}: ${lastProblem}.`);
}

/**
 * True when npm holds exactly this version of the package, false when it does
 * not.
 *
 * npm answers 404 for a version it does not hold, and for a name it does not
 * hold. Any other answer (a network fault, a 5xx, a rate limit) says nothing
 * about the version, so it is retried and then thrown. Reading such a failure
 * as "not published" would make a release publish a version npm already holds.
 *
 * @param {string} name
 * @param {string} version
 * @param {{ fetch?: typeof fetch, retries?: number, retryDelayMs?: number }} [options]
 */
export async function isPublished(name, version, options = {}) {
  const url = `${REGISTRY}/${name.replaceAll('/', '%2F')}/${version}`;
  const response = await askNpm(url, {
    ...options,
    method: 'HEAD',
    answers: [200, 404],
    question: `Cannot tell whether npm holds ${name}@${version}`,
  });
  return response.status === 200;
}

/**
 * The dist-tags of a package on npm: an object with one entry per tag. The key
 * is the tag, and the value is the one version that tag points at.
 *
 * What npm answered for two packages, after 3.14.0-beta.119 was published:
 *
 *   @ohif/core:   { canary: '0.11.1-alpha.9', latest: '3.13.16', beta: '3.14.0-beta.119' }
 *   create-ohif:  { latest: '3.14.0-beta.119', beta: '3.14.0-beta.119' }
 *
 * - `latest` is what a plain `npm install` takes. npm gives it to the first
 *   version of a package, so a package on npm has it.
 * - Every other tag is there only when a version was published with it
 *   (`--tag beta`), or it was added by hand. A caller must expect any of them
 *   to be missing, and tags it does not know, such as `canary` above.
 * - Two tags can point at the same version, as with create-ohif above.
 *
 * For a name npm does not hold, it answers 401 when the name has a scope
 * (`@ohif/...`), and 404 when it has none; both are thrown at once. Any other
 * answer but 200 says nothing, so it is retried as in `isPublished`, and then
 * thrown.
 *
 * @param {string} name
 * @param {{ fetch?: typeof fetch, retries?: number, retryDelayMs?: number }} [options]
 * @returns {Promise<Record<string, string>>} Each tag and its version.
 */
export async function getDistTags(name, options = {}) {
  const url = `${REGISTRY}/-/package/${name.replaceAll('/', '%2F')}/dist-tags`;
  const response = await askNpm(url, {
    ...options,
    answers: [200, 401, 404],
    question: `Cannot read the dist-tags of ${name}`,
  });
  if (response.status !== 200) {
    throw new Error(`Cannot read the dist-tags of ${name}: npm answered ${response.status}.`);
  }
  return response.json();
}

/**
 * The packages of the given set that npm does not hold at their version, as
 * `name@version` strings.
 */
export async function findUnpublished(packages, options) {
  const missing = [];
  for (const { name, version } of packages) {
    if (!(await isPublished(name, version, options))) {
      missing.push(`${name}@${version}`);
    }
  }
  return missing;
}
