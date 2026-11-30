import assert from 'node:assert/strict';
import test from 'node:test';

import { VERSION_COMMIT_SUBJECT, chooseReleaseMode, compareVersions } from './release-mode.mjs';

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

test('any other branch is an error', () => {
  assert.throws(
    () => chooseReleaseMode(master({ branch: 'feat/some-branch' })),
    /master and release\/\* only/
  );
});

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
