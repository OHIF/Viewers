import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, afterEach, beforeEach, mock } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkTag,
  chooseTag,
  isVersionConflict,
  pnpmPublishArgs,
  publishPackages,
  shouldPromoteLatest,
} from '../publish-package.mjs';
import { TARBALL_LIST, packPackages } from './pack-packages.mjs';
import { readPublishablePackages } from './workspace-packages.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The tests publish workspaces of their own, and not this checkout. Each holds
// the published packages of the checkout, by name and in publish order, and
// every package carries the workspace's version. The checkout itself carries a
// beta version on master and a stable version on a release branch. Most tests
// publish the beta workspace with the "beta" tag; the tests of `latest`
// publish the stable one with the "latest" tag.
const BETA_VERSION = '3.14.0-beta.7';
const STABLE_VERSION = '3.13.19';

function makeWorkspace(version) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-publish-workspace-'));
  for (const { dir, name } of readPublishablePackages(repoRoot)) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(
      path.join(root, dir, 'package.json'),
      JSON.stringify({ name, version }, null, 2) + '\n'
    );
  }
  return root;
}

const workspaceRoot = makeWorkspace(BETA_VERSION);
const stableRoot = makeWorkspace(STABLE_VERSION);
after(() => {
  fs.rmSync(workspaceRoot, { recursive: true, force: true });
  fs.rmSync(stableRoot, { recursive: true, force: true });
});

const workspace = readPublishablePackages(workspaceRoot);
const idOf = name => `${name}@${BETA_VERSION}`;
const ids = workspace.map(pkg => idOf(pkg.name));

// publishPackages prints what it does, and some tests make an upload fail on
// purpose. Left alone, a run where every test passes shows lines such as
// "Publishing @ohif/core..." and "Failed to publish...", which read as a real
// release and a real failure. So each test catches what is printed. A test
// can still read it: see printed().
beforeEach(() => {
  mock.method(console, 'log', () => {});
  mock.method(console, 'error', () => {});
});
afterEach(() => mock.restoreAll());

// The lines the script printed as errors and warnings, in this test so far.
const printed = () => console.error.mock.calls.map(call => call.arguments.join(' '));
// The plain lines it printed.
const logged = () => console.log.mock.calls.map(call => call.arguments.join(' '));

// Stands in for `pnpm pack`, as in pack-packages.test.mjs.
function fakePack(packageDir, outDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  const filename = path.join(
    outDir,
    `${manifest.name.replace('@', '').replace('/', '-')}-${manifest.version}.tgz`
  );
  fs.writeFileSync(filename, `packed ${manifest.name}@${manifest.version}`);
  return { name: manifest.name, version: manifest.version, filename };
}

// A folder of tarballs of a test workspace.
function makeTarballs(t, rootDir = workspaceRoot) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-publish-')), 'tarballs');
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  packPackages(dir, { rootDir, pack: fakePack });
  return dir;
}

// Stand-ins for the steps that reach npm. Nothing here does.
// - `onNpm`: the packages npm holds, by name. An upload adds to it.
// - `failing`: uploads of these names throw, this many times each.
// - `latest`: where npm's `latest` points, for every package, or by name.
//   An answer of `Error` cannot be read.
function fakeNpm({ onNpm = [], failing = {}, latest = {} } = {}) {
  const held = new Set(onNpm);
  const left = { ...failing };
  const calls = { publish: [], promote: [], sleep: 0 };
  const latestOf = name => (typeof latest === 'string' || latest === Error ? latest : latest[name]);
  const deps = {
    published: async name => held.has(name),
    distTags: async name => {
      if (latestOf(name) === Error) {
        throw new Error(`Cannot read the dist-tags of ${name}: npm answered 503.`);
      }
      return { latest: latestOf(name) };
    },
    publish: (tarballPath, options) => {
      // fakePack wrote the package's name into the file.
      const [, name] = /^packed (.+)@/.exec(fs.readFileSync(tarballPath, 'utf8'));
      calls.publish.push({ name, tarballPath, ...options });
      if (left[name] > 0) {
        left[name] -= 1;
        throw new Error(`upload of ${name} failed`);
      }
      if (!options.dryRun) {
        held.add(name);
      }
    },
    promote: async (name, version, options) => {
      calls.promote.push({ name, version, ...options });
    },
    sleep: async () => {
      calls.sleep += 1;
    },
  };
  return { deps, calls, held };
}

const run = (t, npm, options = {}) => {
  const { rootDir = workspaceRoot, ...rest } = options;
  return publishPackages({
    tarballsDir: makeTarballs(t, rootDir),
    tag: 'beta',
    rootDir,
    deps: npm.deps,
    ...rest,
  });
};

// A stable release: the stable workspace, with the "latest" tag.
const runStable = (t, npm, options = {}) =>
  run(t, npm, { rootDir: stableRoot, tag: 'latest', ...options });

const stableId = name => `${name}@${STABLE_VERSION}`;
const tagsGiven = npm => [...new Set(npm.calls.publish.map(call => call.tag))];

test('uploads every package npm lacks, in publish order, with the tag', async t => {
  const npm = fakeNpm();
  const result = await run(t, npm);

  assert.deepEqual(result, { published: ids, skipped: [], failed: [] });
  assert.equal(npm.calls.publish.length, workspace.length);
  for (const call of npm.calls.publish) {
    assert.equal(call.tag, 'beta');
    assert.equal(call.dryRun, false);
    assert.ok(path.isAbsolute(call.tarballPath), 'the tarball is named by its full path');
    assert.ok(fs.existsSync(call.tarballPath));
  }
});

test('skips a version npm holds already, so a release can run again', async t => {
  const npm = fakeNpm({ onNpm: ['@ohif/core', '@ohif/i18n'] });
  const result = await run(t, npm);

  assert.deepEqual(result.skipped, [idOf('@ohif/core'), idOf('@ohif/i18n')]);
  assert.equal(result.published.length, workspace.length - 2);
  assert.equal(npm.calls.publish.length, workspace.length - 2);
});

test('tries every package after one fails, and reports the failure', async t => {
  const npm = fakeNpm({ failing: { '@ohif/ui-next': 99 } });
  const result = await run(t, npm);

  assert.deepEqual(result.failed, [idOf('@ohif/ui-next')]);
  assert.equal(result.published.length, workspace.length - 1);
  assert.ok(result.published.includes(ids[ids.length - 1]), 'packages after the failure are tried');
  assert.ok(
    printed().some(line => line.includes(`Failed to publish ${idOf('@ohif/ui-next')}`)),
    'the failure is printed, with the name of the package'
  );
});

test('tries an upload three times before it gives up', async t => {
  const npm = fakeNpm({ failing: { '@ohif/core': 99 } });
  await run(t, npm);
  const attempts = npm.calls.publish.filter(call => call.name === '@ohif/core');
  assert.equal(attempts.length, 3);
  assert.equal(npm.calls.sleep, 2);
});

test('waits 30 seconds before it tries an upload again', async t => {
  const npm = fakeNpm({ failing: { '@ohif/core': 1 } });
  const waits = [];
  npm.deps.sleep = async ms => waits.push(ms);

  await run(t, npm);
  assert.deepEqual(waits, [30_000]);
});

test('an upload that fails once and then works is published', async t => {
  const npm = fakeNpm({ failing: { '@ohif/core': 1 } });
  const result = await run(t, npm);
  assert.deepEqual(result.failed, []);
  assert.ok(result.published.includes(idOf('@ohif/core')));
});

test('an upload that reached npm, though its answer was lost, is not sent again', async t => {
  const npm = fakeNpm();
  let asked = 0;
  // npm lacks the version before the upload, and holds it after.
  npm.deps.published = async name => name === '@ohif/core' && ++asked > 1;
  let uploads = 0;
  const publish = npm.deps.publish;
  npm.deps.publish = (tarballPath, options) => {
    if (tarballPath.includes('ohif-core-')) {
      uploads += 1;
      throw new Error('socket hang up');
    }
    publish(tarballPath, options);
  };

  const result = await run(t, npm);
  assert.equal(uploads, 1);
  assert.ok(result.published.includes(idOf('@ohif/core')));
  assert.deepEqual(result.failed, []);
});

// npm answers the question before the upload of @ohif/core, and none after it.
function npmCannotBeAskedAfterTheUpload(npm) {
  const published = npm.deps.published;
  let asked = 0;
  npm.deps.published = async name => {
    if (name === '@ohif/core' && ++asked > 1) {
      throw new Error('npm answered 503');
    }
    return published(name);
  };
}

const uploadsOfCore = npm => npm.calls.publish.filter(call => call.name === '@ohif/core');

test('an upload is tried again when npm cannot be asked whether it arrived', async t => {
  const npm = fakeNpm({ failing: { '@ohif/core': 1 } });
  npmCannotBeAskedAfterTheUpload(npm);

  const result = await run(t, npm);
  assert.equal(uploadsOfCore(npm).length, 2);
  assert.ok(result.published.includes(idOf('@ohif/core')));
  assert.deepEqual(result.failed, []);
  assert.ok(
    printed().some(line =>
      line.includes(`Could not ask npm whether it holds ${idOf('@ohif/core')}`)
    ),
    'the question that failed is printed'
  );
});

test('the error of the upload is reported, also when npm cannot be asked', async t => {
  const npm = fakeNpm({ failing: { '@ohif/core': 99 } });
  npmCannotBeAskedAfterTheUpload(npm);

  const result = await run(t, npm);
  assert.equal(uploadsOfCore(npm).length, 3);
  assert.deepEqual(result.failed, [idOf('@ohif/core')]);
  assert.ok(
    printed().some(line =>
      line.includes(`Failed to publish ${idOf('@ohif/core')}: upload of @ohif/core failed`)
    ),
    'the failure names the error of the upload, not of the question'
  );
});

// What pnpm printed on 2026-12-09 for an upload of a version npm held, as
// runPnpm passes it on, with the names of the test workspace.
const REFUSED_AS_DUPLICATE =
  'pnpm publish failed: Error: ERR_PNPM_FAILED_TO_PUBLISH\n\n' +
  `  × Failed to publish package @ohif/core@${BETA_VERSION} (status 403 Forbidden): ` +
  '{"success":false,"error":"You cannot publish over the previously published versions: ' +
  `${BETA_VERSION}."}`;

// Uploads of @ohif/core answer as given, in turn: an Error to throw, or
// nothing for an upload that works. npm lists no version of it at any point.
function npmAnswersUploadsOfCore(npm, answers) {
  const publish = npm.deps.publish;
  npm.deps.publish = (tarballPath, options) => {
    if (!tarballPath.includes('ohif-core-')) {
      return publish(tarballPath, options);
    }
    npm.calls.publish.push({ name: '@ohif/core', tarballPath, ...options });
    const answer = answers.shift();
    if (answer) {
      throw answer;
    }
  };
}

test('a version npm refuses as a duplicate is held, though npm lists it nowhere', async t => {
  const npm = fakeNpm();
  npmAnswersUploadsOfCore(npm, [new Error(REFUSED_AS_DUPLICATE)]);

  const result = await run(t, npm);
  assert.equal(uploadsOfCore(npm).length, 1);
  assert.deepEqual(result.skipped, [idOf('@ohif/core')]);
  assert.deepEqual(result.failed, []);
  assert.equal(npm.calls.sleep, 0);
  assert.ok(
    logged().some(line => line.includes(`npm holds ${idOf('@ohif/core')} already`)),
    'the refusal is printed as npm holding the version'
  );
});

test('an upload whose answer was lost, and that npm then refuses as a duplicate, is published', async t => {
  const npm = fakeNpm();
  npmAnswersUploadsOfCore(npm, [new Error('socket hang up'), new Error(REFUSED_AS_DUPLICATE)]);

  const result = await run(t, npm);
  assert.equal(uploadsOfCore(npm).length, 2);
  assert.ok(result.published.includes(idOf('@ohif/core')));
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.failed, []);
});

test("isVersionConflict knows npm's refusal of a duplicate, and nothing else", () => {
  assert.equal(isVersionConflict(REFUSED_AS_DUPLICATE), true);
  assert.equal(isVersionConflict('pnpm publish failed: 409 Conflict EPUBLISHCONFLICT'), true);
  assert.equal(isVersionConflict('pnpm publish failed: socket hang up'), false);
  assert.equal(isVersionConflict('pnpm publish failed: 403 Forbidden'), false);
});

test('a dry run goes through every step, and says so to each one', async t => {
  const npm = fakeNpm();
  const result = await run(t, npm, { dryRun: true });

  assert.equal(result.published.length, workspace.length);
  assert.ok(npm.calls.publish.every(call => call.dryRun === true));
  assert.ok(npm.calls.promote.every(call => call.dryRun === true));
  assert.equal(npm.held.size, 0, 'nothing reached npm');
});

// The packages here whose latest tag follows the betas: create-ohif, where it
// is published. A release branch publishes none, and moves no tag.
const followsBeta = workspace.map(pkg => pkg.name).filter(name => name === 'create-ohif');
const publishesCreateOhif = {
  skip: followsBeta.length ? false : 'create-ohif is not published here',
};

test('a beta moves the latest tag of create-ohif, and of nothing else', async t => {
  const npm = fakeNpm();
  await run(t, npm);
  assert.deepEqual(
    npm.calls.promote.map(call => call.name),
    followsBeta
  );
});

test(
  'the latest tag is left alone when create-ohif did not reach npm',
  publishesCreateOhif,
  async t => {
    const npm = fakeNpm({ failing: { 'create-ohif': 99 } });
    const result = await run(t, npm);
    assert.deepEqual(result.failed, [idOf('create-ohif')]);
    assert.deepEqual(npm.calls.promote, []);
  }
);

test('a failure to move the latest tag does not fail the release', publishesCreateOhif, async t => {
  const npm = fakeNpm();
  npm.deps.promote = async () => {
    throw new Error('403 Forbidden');
  };
  const result = await run(t, npm);
  assert.deepEqual(result.failed, []);
  assert.equal(result.published.length, workspace.length);
  assert.ok(
    printed().some(line => line.includes('Could not move create-ohif@latest')),
    'the tag that did not move is printed as a warning'
  );
});

test('a published package without a tarball stops the release before any upload', async t => {
  const tarballsDir = makeTarballs(t);
  const listPath = path.join(tarballsDir, TARBALL_LIST);
  const list = JSON.parse(fs.readFileSync(listPath, 'utf8'));
  list.packages = list.packages.filter(pkg => pkg.name !== '@ohif/i18n');
  fs.writeFileSync(listPath, JSON.stringify(list));

  const npm = fakeNpm();
  await assert.rejects(
    publishPackages({ tarballsDir, tag: 'beta', rootDir: workspaceRoot, deps: npm.deps }),
    /@ohif\/i18n has no tarball/
  );
  assert.equal(npm.calls.publish.length, 0);
});

test('tarballs of another version stop the release before any upload', async t => {
  const tarballsDir = makeTarballs(t);
  const listPath = path.join(tarballsDir, TARBALL_LIST);
  const list = JSON.parse(fs.readFileSync(listPath, 'utf8'));
  list.version = '3.14.0-beta.1';
  for (const pkg of list.packages) {
    pkg.version = '3.14.0-beta.1';
  }
  fs.writeFileSync(listPath, JSON.stringify(list));

  const npm = fakeNpm();
  await assert.rejects(
    publishPackages({ tarballsDir, tag: 'beta', rootDir: workspaceRoot, deps: npm.deps }),
    /but the workspace carries/
  );
  assert.equal(npm.calls.publish.length, 0);
});

test('a stable version takes "latest" while npm\'s latest is lower', async t => {
  const npm = fakeNpm({ latest: '3.13.18' });
  const result = await runStable(t, npm);
  assert.equal(result.published.length, workspace.length);
  assert.deepEqual(tagsGiven(npm), ['latest']);
});

test('a stable version takes "latest" while npm\'s latest is a prerelease', async t => {
  // A package's first stable release, after betas that held `latest`.
  const npm = fakeNpm({ latest: '3.14.0-beta.7' });
  await runStable(t, npm);
  assert.deepEqual(tagsGiven(npm), ['latest']);
});

test('a stable version takes "latest" when npm has no latest', async t => {
  const npm = fakeNpm();
  await runStable(t, npm);
  assert.deepEqual(tagsGiven(npm), ['latest']);
});

test('a patch of an older line takes the tag of its line, and leaves "latest" alone', async t => {
  // 3.13.19, once 3.14.0 is out.
  const npm = fakeNpm({ latest: '3.14.0' });
  const result = await runStable(t, npm);

  assert.equal(result.published.length, workspace.length);
  assert.deepEqual(tagsGiven(npm), ['latest-3.13']);
  assert.ok(
    printed().some(line =>
      line.includes(
        `@ohif/core@3.14.0 holds "latest", above 3.13.19: ${stableId('@ohif/core')} takes "latest-3.13", and "latest" stays.`
      )
    ),
    'the tag it takes instead is printed, with the reason'
  );
});

test('the tag is chosen for each package, from where its own "latest" points', async t => {
  const npm = fakeNpm({ latest: { '@ohif/core': '3.14.0' } });
  await runStable(t, npm);
  const tagOf = name => npm.calls.publish.find(call => call.name === name).tag;
  assert.equal(tagOf('@ohif/core'), 'latest-3.13');
  assert.equal(tagOf('@ohif/i18n'), 'latest');
});

test('a package whose "latest" cannot be read is not uploaded, and the others are', async t => {
  const npm = fakeNpm({ latest: { '@ohif/core': Error } });
  const result = await runStable(t, npm);

  assert.deepEqual(result.failed, [stableId('@ohif/core')]);
  assert.equal(result.published.length, workspace.length - 1);
  assert.ok(!npm.calls.publish.some(call => call.name === '@ohif/core'), 'no upload under a guess');
});

test('a beta never asks where "latest" points', async t => {
  const npm = fakeNpm({ latest: Error });
  const result = await run(t, npm);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(tagsGiven(npm), ['beta']);
});

test('chooseTag moves a stable version off "latest" only for a higher stable "latest"', () => {
  assert.equal(chooseTag('latest', '3.13.19', '3.14.0'), 'latest-3.13');
  assert.equal(chooseTag('latest', '3.13.19', '4.0.0'), 'latest-3.13');
  assert.equal(chooseTag('latest', '3.13.19', '3.13.18'), 'latest');
  assert.equal(chooseTag('latest', '3.13.19', '3.13.19'), 'latest');
  assert.equal(chooseTag('latest', '3.13.19', '3.14.0-beta.7'), 'latest');
  assert.equal(chooseTag('latest', '3.13.19', undefined), 'latest');
  assert.equal(chooseTag('beta', '3.14.0-beta.8', '3.14.0'), 'beta');
});

test('a real upload asks for provenance', () => {
  const args = pnpmPublishArgs('core.tgz', { tag: 'beta', dryRun: false });
  assert.ok(args.includes('--provenance'));
  assert.ok(!args.includes('--dry-run'));
});

test('a dry run asks for no provenance', () => {
  const args = pnpmPublishArgs('core.tgz', { tag: 'beta', dryRun: true });
  assert.ok(args.includes('--dry-run'));
  assert.ok(!args.includes('--provenance'));
});

test('checkTag keeps prereleases off latest, and stable versions on it', () => {
  checkTag('beta', '3.14.0-beta.119');
  checkTag('latest', '3.13.17');
  assert.throws(() => checkTag('latest', '3.14.0-beta.119'), /must not take the "latest" dist-tag/);
  assert.throws(() => checkTag('beta', '3.13.17'), /takes the "latest" dist-tag/);
  assert.throws(() => checkTag(undefined, '3.13.17'), /is not a dist-tag/);
  assert.throws(() => checkTag('--tag', '3.13.17'), /is not a dist-tag/);
});

test('checkTag takes beta and latest, and no other word', () => {
  // npm would accept each of these as a tag.
  assert.throws(() => checkTag('barf', '3.14.0-beta.119'), /"barf" is not a dist-tag of a release/);
  assert.throws(() => checkTag('betas', '3.14.0-beta.119'), /is not a dist-tag of a release/);
  assert.throws(() => checkTag('Beta', '3.14.0-beta.119'), /is not a dist-tag of a release/);
  assert.throws(() => checkTag('next', '3.14.0-beta.119'), /Pass --tag beta or --tag latest/);
});

test('shouldPromoteLatest moves latest forward only while it is a prerelease', () => {
  assert.equal(shouldPromoteLatest('3.14.0-beta.118', '3.14.0-beta.119'), true);
  assert.equal(shouldPromoteLatest(undefined, '3.14.0-beta.119'), true, 'no latest yet');
  assert.equal(shouldPromoteLatest('3.14.0-beta.119', '3.14.0-beta.119'), false, 'already there');
  assert.equal(shouldPromoteLatest('3.14.0-beta.120', '3.14.0-beta.119'), false, 'never backward');
  assert.equal(shouldPromoteLatest('3.14.0', '3.15.0-beta.0'), false, 'a stable latest stays');
});
