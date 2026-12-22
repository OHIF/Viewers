import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildDeclarations,
  listSourceFiles,
  loadTypeScript,
  publishedTypesEntries,
  writeDeclarations,
} from './build-declarations.mjs';

const ts = loadTypeScript();

// A small repository: a tsconfig.json with an app alias, as the real one has,
// and two SDK packages, @test/core and @test/ext. `files` adds or replaces
// files, by path from the repository root; null removes one.
function makeRepo(t, files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-declarations-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const all = {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        baseUrl: './',
        target: 'ES2022',
        module: 'esnext',
        moduleResolution: 'bundler',
        jsx: 'react-jsx',
        esModuleInterop: true,
        isolatedModules: true,
        paths: { '@state': ['app/state'] },
      },
    }),
    'app/state.ts': 'export const useAppConfig = () => ({ studyListEnabled: true });\n',
    'node_modules/fake-lib/package.json': JSON.stringify({ name: 'fake-lib', types: 'index.d.ts' }),
    'node_modules/fake-lib/index.d.ts': 'export interface Thing { size: number }\n',
    'pkgs/core/package.json': JSON.stringify({
      name: '@test/core',
      module: 'src/index.ts',
      publishConfig: { types: 'dist/types/index.d.ts' },
    }),
    'pkgs/core/src/index.ts': [
      "import './style.css';",
      "import type { Thing } from 'fake-lib';",
      "export * as Types from './types';",
      "export { makeWidget } from './widget';",
      'export const measure = (thing: Thing) => thing.size;',
      '',
    ].join('\n'),
    'pkgs/core/src/style.css': '.a {}\n',
    'pkgs/core/src/widget.ts': [
      'export class Widget {',
      '  private secret = 1;',
      '  name = "widget";',
      '}',
      'export const makeWidget = () => new Widget();',
      '',
    ].join('\n'),
    'pkgs/core/src/widget.test.ts': 'this is not TypeScript\n',
    'pkgs/core/src/types/index.ts': [
      'export type WidgetName = string;',
      "export type * from './AppTypes';",
      '',
    ].join('\n'),
    'pkgs/core/src/types/AppTypes.ts': [
      "import type { Widget } from '../widget';",
      'declare global {',
      '  namespace AppTypes {',
      '    interface Services {',
      '      widget?: Widget;',
      '    }',
      '  }',
      '}',
      '',
    ].join('\n'),
    'pkgs/ext/package.json': JSON.stringify({
      name: '@test/ext',
      module: 'src/index.ts',
      publishConfig: {
        types: 'dist/types/index.d.ts',
        exports: { '.': { types: './dist/types/index.d.ts', default: './dist/ext.umd.js' } },
      },
    }),
    'pkgs/ext/src/index.ts': [
      "import { makeWidget } from '@test/core';",
      // A deep import of a source of another package, as the SDK has some.
      "import { Widget } from '@test/core/src/widget';",
      'export const twoWidgets = () => [makeWidget(), new Widget()];',
      '',
    ].join('\n'),
    ...files,
  };
  for (const [rel, text] of Object.entries(all)) {
    if (text === null) {
      continue;
    }
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return root;
}

const SDK = [
  { name: '@test/core', dir: 'pkgs/core' },
  { name: '@test/ext', dir: 'pkgs/ext' },
];

function build(root, dir) {
  return buildDeclarations({
    repoRoot: root,
    packageDir: path.join(root, dir),
    ts,
    sdkPackages: SDK,
  });
}

test('the build requires the pinned TypeScript compiler API', t => {
  const root = makeRepo(t, {
    'node_modules/typescript/index.js': "module.exports = { version: '7.0.0' };",
  });
  assert.throws(() => loadTypeScript(root), /TypeScript 5 compiler API/);
});

test('one declaration per source file, tests left out, the style import dropped', t => {
  const root = makeRepo(t);
  const result = build(root, 'pkgs/core');

  assert.deepEqual(result.problems, []);
  assert.deepEqual([...result.files.keys()].sort(), [
    'index.d.ts',
    'types/AppTypes.d.ts',
    'types/index.d.ts',
    'widget.d.ts',
  ]);
  const index = result.files.get('index.d.ts');
  assert.doesNotMatch(index, /style\.css/, 'a style import holds no types');
  assert.match(index, /from 'fake-lib'/, 'a package specifier stays as it is');
  assert.match(result.files.get('types/index.d.ts'), /export type \* from '\.\/AppTypes'/);
});

function linkFakeLib(root, dir) {
  const installed = path.join(root, 'node_modules/fake-lib');
  const checkout = path.join(root, dir);
  fs.mkdirSync(path.dirname(checkout), { recursive: true });
  fs.renameSync(installed, checkout);
  fs.symlinkSync(checkout, installed, process.platform === 'win32' ? 'junction' : 'dir');
}

test('a dependency linked from a checkout emits the same declarations as an install', t => {
  const root = makeRepo(t);
  const installed = build(root, 'pkgs/core');
  linkFakeLib(root, 'libs/vendor/packages/fake-lib');
  const linked = build(root, 'pkgs/core');

  assert.deepEqual(linked.problems, []);
  assert.deepEqual(linked.files, installed.files);
});

test('a link to a workspace outside the SDK cannot expose its types', t => {
  const root = makeRepo(t);
  linkFakeLib(root, 'extensions/internal');
  const result = build(root, 'pkgs/core');

  assert.match(result.problems.join('\n'), /extensions\/internal\/index\.d\.ts.*no published SDK/);
});

test('a path into a linked dependency cannot appear in public types', t => {
  const root = makeRepo(t, {
    'pkgs/core/src/index.ts': "export type { Thing } from '../../../node_modules/fake-lib';\n",
  });
  linkFakeLib(root, 'libs/vendor/packages/fake-lib');
  const result = build(root, 'pkgs/core');

  assert.match(result.problems.join('\n'), /'\.\.\/\.\.\/\.\.\/node_modules\/fake-lib'/);
});

test('a file of another SDK package is reached through that package', t => {
  const root = makeRepo(t);
  const result = build(root, 'pkgs/ext');

  assert.deepEqual(result.problems, []);
  const index = result.files.get('index.d.ts');
  // The source imported @test/core/src/widget: a consumer has the declaration.
  assert.match(index, /from '@test\/core\/dist\/types\/widget'/);
  assert.doesNotMatch(index, /\/src\//);
  assert.deepEqual(result.stats.otherPackages, ['@test/core']);
});

test('a package with an exports map is reached only through its exported subpaths', t => {
  const root = makeRepo(t, {
    'pkgs/core/package.json': JSON.stringify({
      name: '@test/core',
      module: 'src/index.ts',
      publishConfig: {
        types: 'dist/types/index.d.ts',
        exports: { '.': { types: './dist/types/index.d.ts', default: './dist/core.js' } },
      },
    }),
  });
  const result = build(root, 'pkgs/ext');

  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /the published exports of @test\/core do not expose/);
});

test('an app alias in the public types is a problem, even where it only infers a type', t => {
  const root = makeRepo(t, {
    'pkgs/ext/src/index.ts': [
      "import { useAppConfig } from '@state';",
      'export const config = () => useAppConfig();',
      '',
    ].join('\n'),
  });
  const result = build(root, 'pkgs/ext');

  // The declaration says `() => any`; the build refuses it instead.
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /Cannot find module '@state'/);
  assert.match(result.problems[0], /an import of the public types/);
});

test('an AppTypes augmentation that the root types do not reach is a problem', t => {
  const root = makeRepo(t, {
    'pkgs/core/src/types/index.ts': 'export type WidgetName = string;\n',
  });
  const result = build(root, 'pkgs/core');

  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /types\/AppTypes\.ts augments AppTypes, but the root types/);
});

test('a public file whose declaration TypeScript cannot emit is a problem', t => {
  const root = makeRepo(t, {
    'pkgs/core/src/widget.ts': [
      // The class is not exported, so the inferred type of makeWidget would
      // have to spell out its private member: TS4094.
      'class Widget {',
      '  private secret = 1;',
      '}',
      'export const makeWidget = () => ({ widget: new Widget() });',
      '',
    ].join('\n'),
    'pkgs/core/src/index.ts': [
      "import { makeWidget } from './widget';",
      "export * as Types from './types';",
      'export const widgets = { made: makeWidget() };',
      '',
    ].join('\n'),
    'pkgs/core/src/types/AppTypes.ts': 'declare global {\n  namespace AppTypes {}\n}\nexport {};\n',
  });
  const result = build(root, 'pkgs/core');

  assert.ok(
    result.problems.some(problem =>
      /index\.d\.ts is in the public types but was not emitted/.test(problem)
    ),
    result.problems.join('\n')
  );
});

test('a source shadowed by another of the same name gives no second declaration', t => {
  const root = makeRepo(t, {
    'pkgs/core/src/types/index.tsx': 'export type Other = number;\n',
  });
  const result = build(root, 'pkgs/core');

  assert.deepEqual(result.problems, []);
  assert.match(result.files.get('types/index.d.ts'), /WidgetName/);
  assert.ok(
    result.notes.some(note => /types\/index\.tsx has no declaration of its own/.test(note))
  );
});

test('no root types entry is a problem', t => {
  const root = makeRepo(t, {
    'pkgs/core/package.json': JSON.stringify({ name: '@test/core', module: 'src/index.ts' }),
  });
  const result = build(root, 'pkgs/core');
  assert.ok(result.problems.some(problem => /names no root types/.test(problem)));
});

test('publishedTypesEntries reads the types of publishConfig and of its exports map', () => {
  const { entries, problems } = publishedTypesEntries({
    publishConfig: {
      types: 'dist/types/index.d.ts',
      exports: {
        '.': { types: './dist/types/index.d.ts', default: './dist/a.umd.js' },
        './config': './config.js',
        './components/*': { types: './dist/types/components/*.d.ts', default: './src/c/*.tsx' },
      },
    },
  });
  assert.deepEqual(problems, []);
  assert.deepEqual(entries, [
    { subpath: '.', rel: 'index' },
    { subpath: './components/*', rel: 'components/*' },
  ]);

  const mismatch = publishedTypesEntries({
    publishConfig: {
      types: 'dist/types/other.d.ts',
      exports: { '.': { types: './dist/types/index.d.ts' }, './x': { types: './src/x.ts' } },
    },
  });
  assert.equal(mismatch.problems.length, 2);
  assert.match(mismatch.problems[0], /types of '.\/x' \(.\/src\/x\.ts\) is not a \.d\.ts file/);
  assert.match(
    mismatch.problems[1],
    /publishConfig\.types .* and the types of exports\['.'\] differ/
  );
});

test('listSourceFiles leaves out tests, mocks and non-sources', t => {
  const root = makeRepo(t, {
    'pkgs/core/src/__tests__/a.ts': '',
    'pkgs/core/src/__mocks__/b.ts': '',
    'pkgs/core/src/c.spec.tsx': '',
    'pkgs/core/src/d.draft-test.js': '',
    'pkgs/core/src/data.json': '{}',
    'pkgs/core/src/e.js': '',
  });
  const files = listSourceFiles(path.join(root, 'pkgs/core/src')).map(file =>
    path.relative(path.join(root, 'pkgs/core/src'), file)
  );
  assert.deepEqual(files, [
    'e.js',
    'index.ts',
    path.join('types', 'AppTypes.ts'),
    path.join('types', 'index.ts'),
    'widget.ts',
  ]);
});

test('writeDeclarations replaces dist/types, and a failed build leaves none', t => {
  const root = makeRepo(t);
  const packageDir = path.join(root, 'pkgs/core');
  fs.mkdirSync(path.join(packageDir, 'dist/types/old'), { recursive: true });
  fs.writeFileSync(path.join(packageDir, 'dist/types/old/stale.d.ts'), '');
  fs.writeFileSync(path.join(packageDir, 'dist/core.umd.js'), 'bundle');

  writeDeclarations(packageDir, new Map([['a/b.d.ts', 'export {};\n']]));
  assert.ok(fs.existsSync(path.join(packageDir, 'dist/types/a/b.d.ts')));
  assert.ok(!fs.existsSync(path.join(packageDir, 'dist/types/old')), 'stale declarations go');
  assert.ok(fs.existsSync(path.join(packageDir, 'dist/core.umd.js')), 'the bundle stays');

  writeDeclarations(packageDir, null);
  assert.ok(!fs.existsSync(path.join(packageDir, 'dist/types')));

  assert.throws(
    () => writeDeclarations(packageDir, new Map([['../../escape.d.ts', '']])),
    /Refusing to write/
  );
});
