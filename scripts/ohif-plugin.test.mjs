// Tests for scripts/ohif-plugin.mjs. Each test works in a temporary folder:
// its own pluginConfig.json, root package.json and node_modules, and a fake
// pnpm that records what it was asked to install. doctor still reads the real
// checkout's version.txt and workspace folders, so its output also mentions
// the in-tree plugins; the assertions only look at the lines under test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HOST_SINGLETON_PACKAGES, cmdAdd, cmdDoctor, packageOf } from './ohif-plugin.mjs';

const require = createRequire(import.meta.url);

function makeCtx(packages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-plugin-'));
  const ctx = {
    configPath: path.join(dir, 'pluginConfig.json'),
    rootPkgPath: path.join(dir, 'package.json'),
    appPkgPath: path.join(dir, 'app-package.json'),
    nodeModulesDir: path.join(dir, 'node_modules'),
    installs: [],
  };
  fs.writeFileSync(ctx.configPath, JSON.stringify({ extensions: [], modes: [] }, null, 2));
  fs.writeFileSync(ctx.rootPkgPath, JSON.stringify({ name: 'root', dependencies: {} }, null, 2));
  for (const pkg of packages) {
    const pkgDir = path.join(ctx.nodeModulesDir, pkg.name);
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(pkg, null, 2));
  }
  // The packages are already "installed"; the fake only records the call and
  // adds the root dependency, as `pnpm add -w` would.
  ctx.runPnpm = args => {
    ctx.installs.push(args.join(' '));
    const rootPkg = JSON.parse(fs.readFileSync(ctx.rootPkgPath, 'utf8'));
    const spec = args[args.length - 1];
    const name = spec.slice(0, spec.lastIndexOf('@') > 0 ? spec.lastIndexOf('@') : undefined);
    rootPkg.dependencies[name] = spec.slice(name.length + 1);
    fs.writeFileSync(ctx.rootPkgPath, JSON.stringify(rootPkg, null, 2));
  };
  return ctx;
}

const trainingPackages = [
  {
    name: 'ohif-mode-training',
    version: '0.0.2',
    keywords: ['ohif-mode'],
    peerDependencies: { '@ohif/core': '>=3.13.0-beta.0 <4', 'ohif-extension-training': '^0.0.2', react: '^19.2.7' },
  },
  { name: 'ohif-extension-training', version: '0.0.2', keywords: ['ohif-extension'] },
  { name: 'react', version: '19.2.7' },
];

// Run fn with console.log captured; returns the printed lines.
function captureLog(t, fn) {
  const lines = [];
  t.mock.method(console, 'log', (...parts) => lines.push(parts.join(' ')));
  fn();
  t.mock.restoreAll();
  return lines;
}

test('add also installs and declares the OHIF plugins a mode lists as peers', t => {
  const ctx = makeCtx(trainingPackages);
  const lines = captureLog(t, () => cmdAdd(['ohif-mode-training@0.0.2', '--mode'], ctx));

  const config = JSON.parse(fs.readFileSync(ctx.configPath, 'utf8'));
  assert.deepEqual(config.modes, [{ packageName: 'ohif-mode-training' }]);
  assert.deepEqual(config.extensions, [{ packageName: 'ohif-extension-training' }]);
  assert.deepEqual(ctx.installs, [
    'add -w ohif-mode-training@0.0.2',
    'add -w ohif-extension-training@^0.0.2',
  ]);
  assert.ok(
    lines.some(line => line.includes('(a peer of ohif-mode-training)')),
    lines.join('\n')
  );
});

test('add --no-peers adds only the named package', t => {
  const ctx = makeCtx(trainingPackages);
  captureLog(t, () => cmdAdd(['ohif-mode-training@0.0.2', '--mode', '--no-peers'], ctx));

  const config = JSON.parse(fs.readFileSync(ctx.configPath, 'utf8'));
  assert.deepEqual(config.modes, [{ packageName: 'ohif-mode-training' }]);
  assert.deepEqual(config.extensions, []);
  assert.deepEqual(ctx.installs, ['add -w ohif-mode-training@0.0.2']);
});

test('add skips optional peers and follows the peers of a peer it adds', t => {
  const ctx = makeCtx([
    {
      name: 'ohif-mode-chain',
      keywords: ['ohif-mode'],
      peerDependencies: { 'ohif-extension-a': '^1.0.0', 'ohif-extension-optional': '^1.0.0' },
      peerDependenciesMeta: { 'ohif-extension-optional': { optional: true } },
    },
    {
      name: 'ohif-extension-a',
      keywords: ['ohif-extension'],
      peerDependencies: { 'ohif-extension-b': '^2.0.0' },
    },
    { name: 'ohif-extension-b', keywords: ['ohif-extension'] },
    { name: 'ohif-extension-optional', keywords: ['ohif-extension'] },
  ]);
  const lines = captureLog(t, () => cmdAdd(['ohif-mode-chain', '--mode'], ctx));

  const config = JSON.parse(fs.readFileSync(ctx.configPath, 'utf8'));
  assert.deepEqual(config.extensions, [
    { packageName: 'ohif-extension-a' },
    { packageName: 'ohif-extension-b' },
  ]);
  assert.deepEqual(ctx.installs, [
    'add -w ohif-mode-chain',
    'add -w ohif-extension-a@^1.0.0',
    'add -w ohif-extension-b@^2.0.0',
  ]);
  assert.ok(
    lines.some(line => line.includes('ohif-extension-b') && line.includes('(a peer of ohif-extension-a)')),
    lines.join('\n')
  );
});

test('doctor warns when a declared plugin peer-requires something not installed', t => {
  const ctx = makeCtx([]);
  const modeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-plugin-mode-'));
  fs.writeFileSync(
    path.join(modeDir, 'package.json'),
    JSON.stringify({
      name: 'ohif-mode-linked',
      keywords: ['ohif-mode'],
      peerDependencies: {
        'ohif-extension-not-installed': '^1.0.0',
        'ohif-extension-optional-missing': '^1.0.0',
      },
      peerDependenciesMeta: { 'ohif-extension-optional-missing': { optional: true } },
    })
  );
  fs.writeFileSync(
    ctx.configPath,
    JSON.stringify({
      extensions: [],
      modes: [{ packageName: 'ohif-mode-linked', directory: modeDir.split(path.sep).join('/') }],
    })
  );

  const lines = captureLog(t, () => cmdDoctor([], ctx));
  assert.ok(
    lines.some(line =>
      line.includes(
        "[warn] ohif-mode-linked peer-requires ohif-extension-not-installed, which isn't installed"
      )
    ),
    lines.join('\n')
  );
  assert.ok(!lines.some(line => line.includes('ohif-extension-optional-missing')), lines.join('\n'));
});

// node_modules is hoisted, so a plugin's own dependencies sit next to the
// packages installed for the viewer; the warning tells them apart.
test('doctor says how an undeclared plugin package was installed', t => {
  const ctx = makeCtx([
    { name: 'ohif-extension-listed', keywords: ['ohif-extension'] },
    { name: 'ohif-mode-library', keywords: ['ohif-mode'] },
    { name: 'some-library', dependencies: { 'ohif-extension-deep': '^1.0.0' } },
    { name: 'ohif-extension-deep', keywords: ['ohif-extension'] },
  ]);
  fs.writeFileSync(
    ctx.rootPkgPath,
    JSON.stringify({ name: 'root', dependencies: { 'ohif-extension-listed': '^1.0.0' } })
  );
  const modeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-plugin-mode-'));
  fs.writeFileSync(
    path.join(modeDir, 'package.json'),
    JSON.stringify({
      name: 'ohif-mode-host',
      keywords: ['ohif-mode'],
      dependencies: { 'ohif-mode-library': '^1.0.0', 'some-library': '^1.0.0' },
    })
  );
  fs.writeFileSync(
    ctx.configPath,
    JSON.stringify({
      extensions: [],
      modes: [{ packageName: 'ohif-mode-host', directory: modeDir.split(path.sep).join('/') }],
    })
  );

  const lines = captureLog(t, () => cmdDoctor([], ctx));
  const has = text =>
    assert.ok(
      lines.some(line => line.includes(text)),
      `${text}\n---\n${lines.join('\n')}`
    );
  has(
    '[warn] ohif-extension-listed (keyword ohif-extension) is installed but not declared — add to "extensions"'
  );
  has(
    '[warn] ohif-mode-library (keyword ohif-mode) is installed as a dependency of ohif-mode-host but not ' +
      'declared — ignore this if it is only imported as a library; if it must be registered for ' +
      'ohif-mode-host to work, add to "modes"'
  );
  has(
    '[warn] ohif-extension-deep (keyword ohif-extension) is installed as an indirect dependency but not declared'
  );
  assert.ok(!lines.some(line => line.includes('ohif-mode-host (keyword')), lines.join('\n'));
});

// A directory plugin gets the host's copy of a shared package for every bare
// import only if the build aliases it. @ohif/extension-default and
// @ohif/extension-cornerstone are aliased by their pluginConfig.json entries
// (getPluginResolveAliases); every other shared package needs a dedupe alias,
// and doctor's singleton list is those aliases' packages.
test('the dedupe aliases cover every package the host shares with plugins', () => {
  const { dedupeAlias } = require('../.rspack/resolveConfig.js');
  const { hostSharedPackages } = require('../.rspack/pluginExternals.js');
  const libraries = hostSharedPackages.filter(name => !/^@ohif\/(extension|mode)-/.test(name));
  for (const name of libraries) {
    const target = dedupeAlias[`${name}$`];
    assert.ok(target, `${name} has no dedupe alias in .rspack/resolveConfig.js`);
    assert.ok(fs.existsSync(target), `${name}$ points at ${target}, which does not exist`);
    assert.ok(
      HOST_SINGLETON_PACKAGES.includes(packageOf(name)),
      `${name} missing from doctor's list`
    );
  }
});

// A directory plugin in its own temporary folder: package.json, the given
// files, and a node_modules holding a stub of each package in `local`.
function makeDirectoryPlugin({ name, dependencies, local = [], files = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-plugin-dir-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name,
      keywords: ['ohif-extension'],
      peerDependencies: { '@ohif/core': '>=3.13.0-beta.0 <4' },
      dependencies,
    })
  );
  for (const pkg of local) {
    fs.mkdirSync(path.join(dir, 'node_modules', pkg), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'node_modules', pkg, 'package.json'),
      JSON.stringify({ name: pkg })
    );
  }
  for (const [rel, lines] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), lines.join('\n') + '\n');
  }
  return dir;
}

function doctorLinesFor(t, dir, name) {
  const ctx = makeCtx([]);
  fs.writeFileSync(
    ctx.configPath,
    JSON.stringify({
      extensions: [{ packageName: name, directory: dir.split(path.sep).join('/') }],
    })
  );
  return captureLog(t, () => cmdDoctor([], ctx)).filter(line => line.includes(name));
}

// The template installs React as a devDependency for its tests, and the typed
// setup installs the host's packages for types: neither is a problem.
test("doctor accepts a directory plugin's own copies of host packages", t => {
  const name = 'ohif-extension-own-copies';
  const dir = makeDirectoryPlugin({
    name,
    local: ['react', 'react-dom', '@ohif/core', '@cornerstonejs/core'],
    files: {
      'src/index.tsx': [
        "import React from 'react';",
        "import { createPortal } from 'react-dom';",
        "import { jsx } from 'react/jsx-runtime';",
        "import { utils } from '@ohif/core';",
        "import type { Types } from '@cornerstonejs/core/types';",
        "import { type IImage } from '@cornerstonejs/core/types';",
        "// import { createRoot } from 'react-dom/client';",
        'export default [React, createPortal, jsx, utils];',
      ],
      'src/ohif.d.ts': ["import { Types } from '@cornerstonejs/core/types';"],
    },
  });

  const lines = doctorLinesFor(t, dir, name);
  assert.ok(
    lines.some(line =>
      line.startsWith(`[ok]   ${name}: no runtime import in src/ reaches its own react, react-dom`)
    ),
    lines.join('\n')
  );
  assert.ok(!lines.some(line => line.startsWith('[warn]')), lines.join('\n'));
});

test("doctor names each subpath import that loads a directory plugin's own copy", t => {
  const name = 'ohif-extension-subpaths';
  const dir = makeDirectoryPlugin({
    name,
    local: ['react-dom', '@cornerstonejs/core', '@ohif/ui-next'],
    files: {
      'src/a.tsx': [
        "import { createRoot } from 'react-dom/client';",
        'import {',
        '  utilities,',
        "} from '@cornerstonejs/core/utilities';",
        "export * from '@ohif/ui-next/lib/utils';",
        "const loaders = () => import('@cornerstonejs/core/loaders');",
        // No local copy of @cornerstonejs/tools: this resolves to the host's.
        "import { Enums } from '@cornerstonejs/tools/enums';",
        'export default [createRoot, utilities, loaders, Enums];',
      ],
    },
  });

  const lines = doctorLinesFor(t, dir, name);
  const reaches = (line, spec) =>
    `[warn] ${name}: src/a.tsx:${line} imports "${spec}", which loads the plugin's own ` +
    `${packageOf(spec)}, not the host's: only the bare "${packageOf(spec)}" resolves to the host's copy`;
  const expected = [
    reaches(1, 'react-dom/client'),
    reaches(2, '@cornerstonejs/core/utilities'),
    reaches(5, '@ohif/ui-next/lib/utils'),
    reaches(6, '@cornerstonejs/core/loaders'),
  ];
  assert.deepEqual(
    lines.filter(line => line.startsWith('[warn]')),
    expected
  );
  assert.ok(!lines.some(line => line.includes('no runtime import')), lines.join('\n'));
});

test("doctor warns about a host package in a directory plugin's dependencies", t => {
  const name = 'ohif-extension-bundles-react';
  const dir = makeDirectoryPlugin({
    name,
    dependencies: { react: '^19.2.7', 'lodash.debounce': '^4.0.8' },
  });

  const lines = doctorLinesFor(t, dir, name);
  assert.ok(
    lines.includes(
      `[warn] ${name} lists react in dependencies — host packages belong in peerDependencies ` +
        '(and in devDependencies when tests or types need them)'
    ),
    lines.join('\n')
  );
});
