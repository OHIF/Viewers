import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { TARBALL_LIST, fileIntegrity, packPackages, readPackedPackages } from './pack-packages.mjs';
import { PUBLISH_DIRS, readPublishablePackages } from './workspace-packages.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-pack-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Stands in for `pnpm pack`: writes a small file named the way pnpm names it,
// and reports it the way pnpm does. No test here runs pnpm.
function fakePack(packageDir, outDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  const filename = path.join(
    outDir,
    `${manifest.name.replace('@', '').replace('/', '-')}-${manifest.version}.tgz`
  );
  fs.writeFileSync(filename, `packed ${manifest.name}@${manifest.version}`);
  return { name: manifest.name, version: manifest.version, filename };
}

test('fileIntegrity is the sha512 checksum in the form npm uses', t => {
  const file = path.join(tempDir(t), 'a.txt');
  fs.writeFileSync(file, 'hello');
  // The sha512 of "hello", in base64.
  assert.equal(
    fileIntegrity(file),
    'sha512-m3HSJL1i83hdltRq0+o9czGb+8KJDKra4t/3JRlnPKcjI8PZm6XBHXx6zG4UuMXaDEZjR1wuXDre9G9zvN7AQw=='
  );
});

test('packPackages packs every published package, in order, and writes the list', t => {
  const out = path.join(tempDir(t), 'packed');
  const list = packPackages(out, { rootDir: repoRoot, pack: fakePack });
  const expected = readPublishablePackages(repoRoot);

  assert.equal(list.version, expected[0].version);
  assert.deepEqual(
    list.packages.map(pkg => pkg.dir),
    PUBLISH_DIRS
  );
  for (const pkg of list.packages) {
    assert.equal(pkg.integrity, fileIntegrity(path.join(out, pkg.file)), pkg.name);
    assert.equal(pkg.file, path.basename(pkg.file), 'the list holds a file name, not a path');
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, TARBALL_LIST), 'utf8')), list);
});

test('packPackages refuses a folder that already holds files', t => {
  const out = tempDir(t);
  fs.writeFileSync(path.join(out, 'left-over.tgz'), 'old');
  assert.throws(() => packPackages(out, { rootDir: repoRoot, pack: fakePack }), /is not empty/);
});

test('packPackages stops when pnpm packed another version than the workspace holds', t => {
  const out = path.join(tempDir(t), 'packed');
  const wrongVersion = (packageDir, outDir) => ({
    ...fakePack(packageDir, outDir),
    version: '0.0.1',
  });
  assert.throws(
    () => packPackages(out, { rootDir: repoRoot, pack: wrongVersion }),
    /but the workspace holds/
  );
});

test('readPackedPackages returns the list, with the full path of each file', t => {
  const out = path.join(tempDir(t), 'packed');
  const written = packPackages(out, { rootDir: repoRoot, pack: fakePack });
  const read = readPackedPackages(out);

  assert.equal(read.version, written.version);
  assert.equal(read.packages.length, written.packages.length);
  for (const pkg of read.packages) {
    assert.equal(pkg.path, path.join(out, pkg.file));
    assert.ok(fs.existsSync(pkg.path));
  }
});

test('readPackedPackages refuses a file that changed after it was packed', t => {
  const out = path.join(tempDir(t), 'packed');
  const { packages } = packPackages(out, { rootDir: repoRoot, pack: fakePack });
  fs.appendFileSync(path.join(out, packages[0].file), ' and one more byte');
  assert.throws(() => readPackedPackages(out), /its checksum differs/);
});

test('readPackedPackages refuses a missing file', t => {
  const out = path.join(tempDir(t), 'packed');
  const { packages } = packPackages(out, { rootDir: repoRoot, pack: fakePack });
  fs.rmSync(path.join(out, packages[2].file));
  assert.throws(() => readPackedPackages(out), /is missing from/);
});

test('readPackedPackages refuses a folder without a list', t => {
  assert.throws(() => readPackedPackages(tempDir(t)), /tarball-list\.json is missing/);
});

test('readPackedPackages refuses a list that points outside its folder', t => {
  const out = path.join(tempDir(t), 'packed');
  const list = packPackages(out, { rootDir: repoRoot, pack: fakePack });
  list.packages[0].file = `../${list.packages[0].file}`;
  fs.writeFileSync(path.join(out, TARBALL_LIST), JSON.stringify(list));
  assert.throws(() => readPackedPackages(out), /not a plain file name/);
});
