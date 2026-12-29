import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  PUBLISH_DIRS,
  findUnpublished,
  getDistTags,
  isPublished,
  readPublishablePackages,
  readWorkspacePackages,
} from './workspace-packages.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// A fetch that answers each call with the next entry: a status code, an
// Error to throw, or an object to answer 200 with as JSON.
function fakeFetch(...answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init?.method });
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (answer instanceof Error) {
      throw answer;
    }
    if (typeof answer === 'number') {
      return { status: answer };
    }
    return { status: 200, json: async () => answer };
  };
  return { fetchImpl, calls };
}

const quick = fetchImpl => ({ fetch: fetchImpl, retryDelayMs: 0 });

test('PUBLISH_DIRS is exactly the workspace packages that are not private', () => {
  const notPrivate = readWorkspacePackages(repoRoot)
    .filter(pkg => !pkg.private)
    .map(pkg => pkg.dir)
    .sort();
  assert.deepEqual([...PUBLISH_DIRS].sort(), notPrivate);
});

test('readPublishablePackages keeps the publish order and reads name and version', () => {
  const packages = readPublishablePackages(repoRoot);
  assert.deepEqual(
    packages.map(pkg => pkg.dir),
    PUBLISH_DIRS
  );
  for (const pkg of packages) {
    assert.match(pkg.name, /^(@ohif\/[a-z0-9-]+|create-ohif)$/);
    assert.match(pkg.version, /^\d+\.\d+\.\d+/);
  }
});

test('every package of a release carries the same version', () => {
  const versions = new Set(readPublishablePackages(repoRoot).map(pkg => pkg.version));
  assert.equal(versions.size, 1, `versions found: ${[...versions].join(', ')}`);
});

test('isPublished is true for 200 and asks npm for the exact version', async () => {
  const { fetchImpl, calls } = fakeFetch(200);
  assert.equal(await isPublished('@ohif/core', '3.14.0-beta.1', quick(fetchImpl)), true);
  assert.deepEqual(calls, [
    { url: 'https://registry.npmjs.org/@ohif%2Fcore/3.14.0-beta.1', method: 'HEAD' },
  ]);
});

test('isPublished is false for 404', async () => {
  const { fetchImpl, calls } = fakeFetch(404);
  assert.equal(await isPublished('create-ohif', '9.9.9', quick(fetchImpl)), false);
  assert.equal(calls.length, 1);
});

test('isPublished retries a server error and then answers', async () => {
  const { fetchImpl, calls } = fakeFetch(503, 200);
  assert.equal(await isPublished('@ohif/core', '1.0.0', quick(fetchImpl)), true);
  assert.equal(calls.length, 2);
});

test('isPublished throws when npm keeps failing, and never reads that as "not published"', async () => {
  const { fetchImpl, calls } = fakeFetch(500);
  await assert.rejects(
    isPublished('@ohif/core', '1.0.0', quick(fetchImpl)),
    /Cannot tell whether npm holds @ohif\/core@1\.0\.0: npm answered 500/
  );
  assert.equal(calls.length, 3);
});

test('isPublished throws on a network fault', async () => {
  const { fetchImpl } = fakeFetch(new Error('getaddrinfo ENOTFOUND registry.npmjs.org'));
  await assert.rejects(
    isPublished('@ohif/core', '1.0.0', quick(fetchImpl)),
    /Cannot tell whether npm holds .*ENOTFOUND/
  );
});

test('getDistTags reads the tags, and asks npm for the package', async () => {
  const tags = { latest: '3.13.19', beta: '3.14.0-beta.142' };
  const { fetchImpl, calls } = fakeFetch(tags);
  assert.deepEqual(await getDistTags('@ohif/core', quick(fetchImpl)), tags);
  assert.deepEqual(calls, [
    { url: 'https://registry.npmjs.org/-/package/@ohif%2Fcore/dist-tags', method: 'GET' },
  ]);
});

test('getDistTags retries a server error and then answers', async () => {
  const { fetchImpl, calls } = fakeFetch(503, { latest: '3.13.19' });
  assert.deepEqual(await getDistTags('@ohif/core', quick(fetchImpl)), { latest: '3.13.19' });
  assert.equal(calls.length, 2);
});

test('getDistTags throws when npm keeps failing', async () => {
  const { fetchImpl, calls } = fakeFetch(503);
  await assert.rejects(
    getDistTags('@ohif/core', quick(fetchImpl)),
    /Cannot read the dist-tags of @ohif\/core: npm answered 503/
  );
  assert.equal(calls.length, 3);
});

test('getDistTags throws at once for a name npm does not hold', async () => {
  const { fetchImpl, calls } = fakeFetch(401);
  await assert.rejects(
    getDistTags('@ohif/nope', quick(fetchImpl)),
    /Cannot read the dist-tags of @ohif\/nope: npm answered 401/
  );
  assert.equal(calls.length, 1);
});

test('findUnpublished lists only the versions npm lacks', async () => {
  const fetchImpl = async url => ({ status: url.includes('i18n') ? 404 : 200 });
  const missing = await findUnpublished(
    [
      { name: '@ohif/core', version: '1.0.0' },
      { name: '@ohif/i18n', version: '1.0.0' },
    ],
    quick(fetchImpl)
  );
  assert.deepEqual(missing, ['@ohif/i18n@1.0.0']);
});
