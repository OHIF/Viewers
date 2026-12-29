import assert from 'node:assert/strict';
import test from 'node:test';

import { compareVersions, isPrerelease, isVersion } from './version-utils.mjs';

test('compareVersions follows the semver order', () => {
  const ascending = [
    '3.13.9',
    '3.13.16',
    '3.14.0-beta.9',
    '3.14.0-beta.10',
    '3.14.0-beta.10.1',
    '3.14.0-rc.1',
    '3.14.0',
    '3.14.1',
    '4.0.0',
  ];
  for (let i = 0; i < ascending.length - 1; i++) {
    assert.ok(compareVersions(ascending[i], ascending[i + 1]) < 0, `${ascending[i]} is lower`);
    assert.ok(compareVersions(ascending[i + 1], ascending[i]) > 0, `${ascending[i + 1]} is higher`);
  }
  assert.equal(compareVersions('3.14.0-beta.1', '3.14.0-beta.1'), 0);
  assert.throws(() => compareVersions('3.14', '3.14.0'), /Cannot compare/);
});

test('isVersion accepts versions, and nothing else', () => {
  for (const version of ['3.14.0', '3.14.0-beta.118', '0.0.1', '3.14.0-rc.1']) {
    assert.equal(isVersion(version), true, version);
  }
  for (const text of ['', '3.14', 'v3.14.0', '3.14.0.1', 'next', ' 3.14.0']) {
    assert.equal(isVersion(text), false, JSON.stringify(text));
  }
});

test('isVersion refuses what npm refuses', () => {
  const leadingZeros = ['3.13.017', '03.13.17', '3.14.0-beta.01'];
  const emptyPrereleaseParts = ['3.14.0-', '3.14.0-.', '3.14.0-beta..1', '3.14.0-beta.'];
  for (const text of [...leadingZeros, ...emptyPrereleaseParts]) {
    assert.equal(isVersion(text), false, text);
  }
});

test('isVersion takes every form of prerelease that npm takes', () => {
  // A zero alone, a word that starts with digits, and a word with a hyphen.
  for (const version of ['3.14.0-0', '3.14.0-beta.0', '3.14.0-0a.1', '3.14.0-alpha-1.x']) {
    assert.equal(isVersion(version), true, version);
  }
});

test('isVersion refuses build metadata, which npm drops', () => {
  assert.equal(isVersion('3.13.17+build.5'), false);
});

test('isPrerelease tells a beta from a stable version', () => {
  assert.equal(isPrerelease('3.14.0-beta.118'), true);
  assert.equal(isPrerelease('3.14.0-rc.1'), true);
  assert.equal(isPrerelease('3.14.0'), false);
  assert.throws(() => isPrerelease('next'), /is not a version/);
});
