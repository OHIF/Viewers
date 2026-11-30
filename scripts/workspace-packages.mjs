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
 * The directories of the published packages. This is the only copy of the
 * list: publish-package.mjs publishes from it, and scripts/verify-tarballs.mjs
 * checks it.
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
 * Two checks keep the list honest:
 * - checkPublishListParity in scripts/verify-tarballs.mjs fails when the list
 *   and the SDK set drift in either direction.
 * - workspace-packages.test.mjs fails when the list and the `private` flags of
 *   the workspace disagree.
 *
 * The order is dependencies first, so a package never reaches npm before the
 * packages it depends on.
 */
export const PUBLISH_DIRS = [
  'platform/core',
  'platform/i18n',
  'platform/ui-next',
  'extensions/default',
  'extensions/cornerstone',
  // @ohif/app: published as the prebuilt viewer (the built dist folder,
  // served as-is with a deployment's own app-config.js). It sits outside the
  // plugin contract.
  'platform/app',
  // create-ohif scaffolder: published tooling alongside the SDK set. It ships
  // raw .mjs files and templates, with no dist UMD, so verify-tarballs.mjs
  // lists it under PUBLISHED_TOOLING (allowed non-private, exempt from the SDK
  // tarball assertions).
  'platform/create-ohif',
];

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
  const { fetch: fetchImpl = fetch, retries = 3, retryDelayMs = 5000 } = options;
  const url = `${REGISTRY}/${name.replace('/', '%2F')}/${version}`;
  let lastProblem;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      // A time limit, so one stuck request cannot hold up the release.
      const response = await fetchImpl(url, {
        method: 'HEAD',
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 200) {
        return true;
      }
      if (response.status === 404) {
        return false;
      }
      lastProblem = `npm answered ${response.status}`;
    } catch (error) {
      lastProblem = error.message;
    }
    if (attempt < retries) {
      await wait(retryDelayMs);
    }
  }

  throw new Error(`Cannot tell whether npm holds ${name}@${version}: ${lastProblem}.`);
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
