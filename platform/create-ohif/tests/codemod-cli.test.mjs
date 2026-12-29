// `create-ohif codemod` as a person runs it: on a workspace written for OHIF
// 3.14 (test/fixtures/ohif-3.14), from this checkout and from the package that
// npm gets. codemods.test.mjs has the cases of each change.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runCodemods, sourceFiles } from '../codemods/index.mjs';
import { definedCommands } from '../codemods/ohif-3.15/removed.mjs';
import { keyName, Source } from '../codemods/source.mjs';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const bin = path.join(packageDir, 'bin', 'create-ohif.mjs');
const fixture = path.join(packageDir, 'test', 'fixtures', 'ohif-3.14');

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coh-codemod-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A copy of the 3.14 workspace. */
function workspace(t) {
  const dir = path.join(tempDir(t), 'workspace');
  fs.cpSync(path.join(fixture, 'before'), dir, { recursive: true });
  return dir;
}

function codemod(cwd, ...args) {
  return spawnSync(process.execPath, [bin, 'codemod', ...args], { cwd, encoding: 'utf8' });
}

/** Every file under a folder, by its path with forward slashes. */
function readTree(dir) {
  return Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => path.join(entry.parentPath, entry.name))
      .sort()
      .map(file => [
        path.relative(dir, file).split(path.sep).join('/'),
        fs.readFileSync(file, 'utf8'),
      ])
  );
}

const before = readTree(path.join(fixture, 'before'));
const after = readTree(path.join(fixture, 'after'));

/** What the codemods leave to a person in the 3.14 workspace. */
const FOLLOW_UPS = [
  "extensions/acme-review/src/fusion.ts:55 'getPTVOIRange' is not registered",
  "extensions/acme-review/src/fusion.ts:62 3.14 ignored the orientation of a 'stack' viewport",
  'extensions/acme-review/src/index.tsx:21 this package registers a viewport and never calls onViewportReady',
  'extensions/acme-review/src/index.tsx:26 getDisplaySetsFromSeries is never called',
  'extensions/acme-review/src/SegmentPanel.tsx:16 setDisplaySetsForViewport is gone',
  'extensions/acme-review/src/SegmentPanel.tsx:39 highlightSegment is gone',
  "extensions/acme-review/src/syncGroups.ts:4 'hydrateseg' is not a synchronizer type",
  'modes/acme-reading/src/ids.ts:10 ',
];

function assertFollowUps(report) {
  const flags = report
    .split('\n')
    .filter(line => line.startsWith('  [flag]'))
    .map(line => line.replace(/^ {2}\[flag\] +/, ''));
  assert.equal(flags.length, FOLLOW_UPS.length, report);
  FOLLOW_UPS.forEach((start, index) => assert.ok(flags[index].startsWith(start), flags[index]));
}

test('codemod --dry-run reports every change and writes nothing', t => {
  const dir = workspace(t);
  const { status, stdout, stderr } = codemod(dir, '.', '--dry-run');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^create-ohif codemod: source changes for OHIF 3\.15\nMode: dry-run/);
  assert.match(
    stdout,
    /\n33 rewrite\(s\) pending in 8 file\(s\), 8 manual follow-up\(s\)\. 11 file/
  );
  assert.ok(stdout.includes('  [rewrite] config/app-config.js:13 strictZSpacingForVolumeViewport'));
  assert.deepEqual(readTree(dir), before);
});

test('codemod migrates the workspace, once', t => {
  const dir = workspace(t);
  const { status, stdout, stderr } = codemod(dir, '.');
  assert.equal(status, 0, stderr);
  const result = readTree(dir);
  assert.deepEqual(Object.keys(result), Object.keys(after));
  for (const [file, text] of Object.entries(after)) {
    assert.equal(result[file], text, file);
  }
  // Lines are those of the written files.
  assertFollowUps(stdout);
  assert.ok(stdout.includes('cornerstone-migrate'), 'points at the codemods of Cornerstone3D');

  const again = codemod(dir, '.');
  assert.match(again.stdout, /\n0 rewrite\(s\) applied in 0 file\(s\), 8 manual follow-up/);
  assertFollowUps(again.stdout);
  assert.deepEqual(readTree(dir), result);
});

test('codemod takes several files and folders and leaves the rest alone', t => {
  const dir = workspace(t);
  const { status, stdout, stderr } = codemod(dir, 'config/app-config.js', 'customizations');
  assert.equal(status, 0, stderr);
  assert.match(stdout, / in 2 file\(s\), 0 manual follow-up\(s\)\. 2 file\(s\) read\./);
  const expected = Object.entries(before).map(([file, text]) => [
    file,
    /^(?:config|customizations)\//.test(file) ? after[file] : text,
  ]);
  assert.deepEqual(readTree(dir), Object.fromEntries(expected));
});

test('codemod leaves out dependencies, builds and dot folders', t => {
  const dir = tempDir(t);
  const old = "export const badge = 'ohif.modalityLoadBadge';\n";
  const skipped = ['node_modules/a', 'dist', 'build', 'coverage', '.ohif', 'src/node_modules/b'];
  for (const folder of [...skipped, 'src']) {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
    fs.writeFileSync(path.join(dir, folder, 'index.js'), old);
  }
  fs.writeFileSync(path.join(dir, 'src', 'notes.md'), old);
  const { stdout } = codemod(dir, '.');
  assert.match(stdout, /\n1 rewrite\(s\) applied in 1 file\(s\), 0 manual follow-up\(s\)\. 1 file/);
  for (const folder of skipped) {
    assert.equal(fs.readFileSync(path.join(dir, folder, 'index.js'), 'utf8'), old, folder);
  }
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'notes.md'), 'utf8'), old);
});

test('codemod refuses a missing path, another kind of file, and no path', t => {
  const dir = workspace(t);
  for (const [args, message] of [
    [['nowhere'], 'codemod: nowhere does not exist'],
    [['config', 'nowhere'], 'codemod: nowhere does not exist'],
    [['modes/acme-reading/package.json'], 'is not a JavaScript, TypeScript or JSONC file'],
    [[], 'Usage: create-ohif codemod <path...> [--dry-run]'],
  ]) {
    const { status, stderr } = codemod(dir, ...args);
    assert.equal(status, 1);
    assert.ok(stderr.includes(message), stderr);
  }
  assert.deepEqual(readTree(dir), before, 'nothing was written');
});

test('a file that does not parse is reported and the others are migrated', t => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'broken.ts'), 'const viewportType = {;\n');
  fs.writeFileSync(path.join(dir, 'fine.ts'), "const id = 'ohif.modalityLoadBadge';\n");
  const { status, stdout } = codemod(dir, '.');
  assert.equal(status, 0);
  assert.ok(stdout.includes('[flag]    broken.ts:1 the file could not be read'), stdout);
  assert.equal(fs.readFileSync(path.join(dir, 'broken.ts'), 'utf8'), 'const viewportType = {;\n');
  assert.equal(
    fs.readFileSync(path.join(dir, 'fine.ts'), 'utf8'),
    "const id = 'ohif.openedBadge';\n"
  );
});

test('a file in another encoding is reported and stays byte for byte', t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'latin1.js');
  const bytes = Buffer.from("// \u00a9 Acme\nconst id = 'ohif.modalityLoadBadge';\n", 'latin1');
  fs.writeFileSync(file, bytes);
  const { status, stdout } = codemod(dir, '.');
  assert.equal(status, 0);
  assert.ok(stdout.includes('[flag]    latin1.js:1 the file is not UTF-8'), stdout);
  assert.deepEqual(fs.readFileSync(file), bytes);
});

test('migrate applies the same changes to the source of a plugin', t => {
  const dir = workspace(t);
  const target = path.join(dir, 'modes', 'acme-reading');
  execFileSync(process.execPath, [bin, 'migrate', target], { encoding: 'utf8' });
  for (const file of ['ids.ts', 'index.ts', 'initToolGroups.ts', 'toolbarButtons.ts']) {
    const relative = `modes/acme-reading/src/${file}`;
    assert.equal(fs.readFileSync(path.join(dir, relative), 'utf8'), after[relative], relative);
  }
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).peerDependencies[
      '@ohif/core'
    ].split(' ')[0],
    '>=3.15.0-beta.0'
  );
});

// npm gets the files that package.json lists and installs its dependencies. A
// codemod that is not listed, or that imports something else, works here in the
// checkout and fails for everybody else.
test('the published package migrates a workspace outside the checkout', t => {
  const dir = tempDir(t);
  const [{ filename }] = JSON.parse(
    execFileSync(
      'npm',
      ['pack', '--json', '--ignore-scripts', '--pack-destination', dir],
      // On Windows npm is a .cmd file, which only a shell can start.
      { cwd: packageDir, encoding: 'utf8', shell: process.platform === 'win32' }
    )
  );
  execFileSync('tar', ['-xzf', filename], { cwd: dir });
  const installed = path.join(dir, 'package');
  const require = createRequire(import.meta.url);
  const { dependencies, version } = require('../package.json');
  for (const name of Object.keys(dependencies)) {
    const link = path.join(installed, 'node_modules', name);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.dirname(require.resolve(`${name}/package.json`)), link, 'junction');
  }

  const published = path.join(installed, 'bin', 'create-ohif.mjs');
  const target = path.join(dir, 'workspace');
  fs.cpSync(path.join(fixture, 'before'), target, { recursive: true });
  const report = execFileSync(process.execPath, [published, 'codemod', '.'], {
    cwd: target,
    encoding: 'utf8',
  });
  assertFollowUps(report);
  assert.deepEqual(readTree(target), after);
  const help = execFileSync(process.execPath, [published, '--help'], { encoding: 'utf8' });
  assert.ok(help.startsWith(`create-ohif ${version}\n`), 'not the version of a checkout');
  assert.ok(help.includes('create-ohif codemod <path...> [--dry-run]'));
});

// The viewer itself is migrated, so whatever is reported here is a mistake: a
// name that OHIF still has, or one that somebody brought back. Tests may name
// what they check is gone.
test("the viewer's own modes, extensions and configurations need no change", () => {
  const { entries, filesRead } = runCodemods(
    [
      'modes',
      'extensions',
      'platform/app/public/config',
      'platform/app/public/customizations',
      'platform/create-ohif/templates',
    ].map(folder => path.join(repoRoot, folder)),
    { dryRun: true }
  );
  assert.ok(filesRead > 500, `reads the checkout (${filesRead} files)`);
  assert.deepEqual(
    entries
      .filter(({ file }) => !/\.test\.[jt]sx?$|__tests__|__mocks__/.test(file))
      .map(({ file, line, message }) => `${path.relative(repoRoot, file)}:${line} ${message}`),
    []
  );
});

const parse = file => new Source(file, fs.readFileSync(file, 'utf8'));

/** The members of each OHIF service that plugins may use, by the name of the service. */
function publicMembers() {
  const folders = ['platform/core/src/services', 'extensions/cornerstone/src/services'];
  const services = new Map();
  for (const file of folders.flatMap(folder => sourceFiles(path.join(repoRoot, folder)))) {
    const source = parse(file);
    const members = source.all('ClassMethod', 'ClassProperty');
    const registration = members.find(member => keyName(member) === 'REGISTRATION')?.value;
    if (registration?.type === 'ObjectExpression') {
      const isPublic = ({ accessibility = 'public', leadingComments }) =>
        accessibility === 'public' &&
        !leadingComments?.some(({ value }) => value.includes('@internal'));
      services.set(
        source.string(source.property(registration, 'name').value),
        new Set(members.filter(isPublic).map(keyName))
      );
    }
  }
  return services;
}

// The report is all that a plugin author has to go by. A line that names a method
// which OHIF renamed, dropped or keeps for itself sends them to a dead end.
test('the codemods write and recommend only what the viewer gives to plugins', () => {
  const messages = sourceFiles(path.join(packageDir, 'codemods/ohif-3.15'))
    .map(parse)
    .flatMap(source => [
      ...source.all('StringLiteral').map(({ value }) => value),
      ...source.all('TemplateElement').map(({ value }) => value.cooked),
    ])
    // The code of 3.14 that a rule compares with has several lines.
    .filter(text => !text.includes('\n'));
  const find = pattern => messages.flatMap(text => [...text.matchAll(pattern)]);

  const services = publicMembers();
  const members = find(/\b(\w+Service)\.(\w+)/g);
  assert.ok(members.length > 30, `finds the members in the messages (${members.length})`);
  for (const [member, service, name] of members) {
    assert.ok(services.get(service)?.has(name), `${member} is not a public member`);
  }
  // A second method of the same service goes without its name: `open(…) or update(…)`.
  const isKnown = name => [...services.values()].some(names => names.has(name));
  const others = ['rgb', 'setToolConfiguration']; // A color, and a method of Cornerstone.
  for (const [, name] of find(/(?<![\w.])([a-z]\w+)\(/g)) {
    assert.ok(isKnown(name) || others.includes(name), `${name}() is not a public method`);
  }

  const folder = path.join(repoRoot, 'extensions/cornerstone/src');
  const commands = sourceFiles(path.join(folder, 'commands')).flatMap(file =>
    definedCommands(parse(file))
  );
  const named = find(/\b[a-z]+[A-Z]\w+(?= (?:or \w+ )?command\b)/g).map(([name]) => name);
  assert.ok(named.includes('loadOpened'), `finds the commands in the messages (${named})`);
  for (const name of named) {
    assert.ok(commands.includes(name), `${name} is not a command`);
  }

  const toolbar = parse(path.join(folder, 'getToolbarModule.tsx')).literals();
  const badge = after['modes/acme-reading/src/toolbarButtons.ts'].match(/\w+\.\w+Badge/g);
  assert.equal(badge.length, 2, 'the button and its evaluator');
  for (const id of badge) {
    assert.ok(
      toolbar.some(([, value]) => value === id),
      `${id} is not in the toolbar module`
    );
  }
});
