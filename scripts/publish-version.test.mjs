import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { commitAndTag, setVersions, versionCommitMessage } from '../publish-version.mjs';
import { VERSION_COMMIT_SUBJECT } from './release-mode.mjs';

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// A small workspace in a temporary git repository: two public packages, one
// private package, the root package.json and version.txt, all at 1.0.0.
function makeWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-publish-version-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });

  writeJson(path.join(root, 'package.json'), { name: 'root', private: true, version: '1.0.0' });
  writeJson(path.join(root, 'platform/core/package.json'), {
    name: '@ohif/core',
    version: '1.0.0',
  });
  writeJson(path.join(root, 'extensions/default/package.json'), {
    name: '@ohif/extension-default',
    version: '1.0.0',
    peerDependencies: { '@ohif/core': 'workspace:*' },
  });
  writeJson(path.join(root, 'modes/basic/package.json'), {
    name: '@ohif/mode-basic',
    version: '1.0.0',
    private: true,
  });
  fs.writeFileSync(path.join(root, 'version.txt'), '1.0.0');

  git('init', '--quiet');
  // The test repository gets its own identity, and signs nothing, whatever the
  // machine's git configuration says.
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgSign', 'false');
  git('add', '.');
  git('commit', '--quiet', '-m', 'start');
  return { root, git };
}

test('setVersions writes the version everywhere, private packages included', t => {
  const { root } = makeWorkspace(t);
  const files = setVersions('1.1.0-beta.0', root);

  assert.deepEqual([...files].sort(), [
    'extensions/default/package.json',
    'modes/basic/package.json',
    'package.json',
    'platform/core/package.json',
    'version.txt',
  ]);
  for (const file of files.filter(name => name.endsWith('package.json'))) {
    assert.equal(readJson(path.join(root, file)).version, '1.1.0-beta.0', file);
  }
  assert.equal(fs.readFileSync(path.join(root, 'version.txt'), 'utf8'), '1.1.0-beta.0');
});

test('setVersions leaves workspace:* references as they are', t => {
  const { root } = makeWorkspace(t);
  setVersions('1.1.0', root);
  const manifest = readJson(path.join(root, 'extensions/default/package.json'));
  assert.deepEqual(manifest.peerDependencies, { '@ohif/core': 'workspace:*' });
});

test('setVersions does not rewrite a version.txt that already names the version', t => {
  const { root } = makeWorkspace(t);
  // A stable version is written by hand, and an editor adds a line break.
  fs.writeFileSync(path.join(root, 'version.txt'), '1.0.1\n');
  setVersions('1.0.1', root);
  assert.equal(fs.readFileSync(path.join(root, 'version.txt'), 'utf8'), '1.0.1\n');
});

test('setVersions refuses text that is not a version', t => {
  const { root } = makeWorkspace(t);
  assert.throws(() => setVersions('', root), /is not a version/);
  assert.throws(() => setVersions('next', root), /is not a version/);
  assert.equal(readJson(path.join(root, 'platform/core/package.json')).version, '1.0.0');
});

test('commitAndTag commits only the version files, and tags the commit', t => {
  const { root, git } = makeWorkspace(t);
  // A change of the worktree that is no part of the release.
  fs.writeFileSync(path.join(root, 'notes.txt'), 'unrelated');

  const tag = commitAndTag('1.1.0', setVersions('1.1.0', root), root);

  assert.equal(tag, 'v1.1.0');
  assert.equal(git('log', '-1', '--format=%s').trim(), versionCommitMessage('1.1.0'));
  assert.equal(git('rev-parse', 'v1.1.0').trim(), git('rev-parse', 'HEAD').trim());
  const committed = git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort();
  assert.deepEqual(committed, [
    'extensions/default/package.json',
    'modes/basic/package.json',
    'package.json',
    'platform/core/package.json',
    'version.txt',
  ]);
  assert.match(git('status', '--porcelain'), /\?\? notes\.txt/);
});

test('commitAndTag leaves a file that was staged before out of the version commit', t => {
  const { root, git } = makeWorkspace(t);
  // A developer staged a file of their own, and then ran the script.
  fs.writeFileSync(path.join(root, 'notes.txt'), 'unrelated');
  git('add', 'notes.txt');

  commitAndTag('1.1.0', setVersions('1.1.0', root), root);

  const committed = git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort();
  assert.deepEqual(committed, [
    'extensions/default/package.json',
    'modes/basic/package.json',
    'package.json',
    'platform/core/package.json',
    'version.txt',
  ]);
  // The file is still staged, as the developer left it.
  assert.equal(git('status', '--porcelain').trim(), 'A  notes.txt');
});

test('the version commit message is one release-mode.mjs recognizes, and skips CI', () => {
  const message = versionCommitMessage('3.14.0-beta.119');
  assert.ok(message.startsWith(VERSION_COMMIT_SUBJECT));
  assert.ok(message.endsWith('[skip ci]'));
  assert.match(message, /3\.14\.0-beta\.119/);
});

test('commitAndTag refuses to move a tag that exists', t => {
  const { root, git } = makeWorkspace(t);
  git('tag', 'v1.1.0');
  const before = git('rev-parse', 'HEAD').trim();

  assert.throws(() => commitAndTag('1.1.0', setVersions('1.1.0', root), root), /exists already/);
  assert.equal(git('rev-parse', 'HEAD').trim(), before, 'no commit was made');
});

test('nothing in the script pushes', () => {
  const source = fs.readFileSync(new URL('../publish-version.mjs', import.meta.url), 'utf8');
  assert.ok(!/['"]push['"]/.test(source), 'publish-version.mjs runs no git push');
});
