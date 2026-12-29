import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadTypeScript } from './build-declarations.mjs';
import { checkSdkConsumerTypes, expectedErrors } from './verify-sdk-types.mjs';

const ts = loadTypeScript();

function tempDir(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFiles(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

// A tarball as `pnpm pack` writes one: the files under package/.
function pack(t, name, files) {
  const dir = tempDir(t, 'ohif-sdk-types-pkg-');
  writeFiles(path.join(dir, 'package'), files);
  const tarball = path.join(dir, `${name.replace('@', '').replace('/', '-')}.tgz`);
  const result = spawnSync('tar', ['-czf', tarball, '-C', dir, 'package'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return { name, path: tarball };
}

const MANIFEST = {
  name: '@test/core',
  version: '1.0.0',
  types: 'dist/types/index.d.ts',
  dependencies: { 'fake-lib': '1.0.0' },
};
const DECLARATIONS = [
  "import type { Thing } from 'fake-lib';",
  'export declare const utils: { size(thing: Thing): number };',
  '',
].join('\n');

// A workspace (its node_modules), a plugin template, and a fixture, all small.
function setUp(
  t,
  { manifest = MANIFEST, declarations = DECLARATIONS, fixture = {}, files = {} } = {}
) {
  const root = tempDir(t, 'ohif-sdk-types-repo-');
  writeFiles(root, {
    'node_modules/fake-lib/package.json': JSON.stringify({ name: 'fake-lib', types: 'index.d.ts' }),
    'node_modules/workspace-only/index.d.ts': 'export type Missing = string;',
    'node_modules/fake-lib/index.d.ts': 'export interface Thing { size: number }\n',
    'node_modules/@types/fake-env/package.json': JSON.stringify({ name: '@types/fake-env' }),
    'node_modules/@types/fake-env/index.d.ts': 'declare const FAKE_ENV: string;\n',
    'node_modules/@types/other-env/package.json': JSON.stringify({ name: '@types/other-env' }),
    'node_modules/@types/other-env/index.d.ts': 'declare const OTHER_ENV: string;\n',
    'template/tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        strict: false,
        skipLibCheck: true,
        noEmit: true,
      },
      include: ['src'],
    }),
    'template/package.json': JSON.stringify({ devDependencies: { '@types/fake-env': '1.0.0' } }),
    'fixture/src/use.ts': [
      "import { utils } from '@test/core';",
      'export const size: number = utils.size({ size: 1 });',
      // The template's @types are there, and only those.
      'export const env: string = FAKE_ENV;',
      '',
    ].join('\n'),
    'fixture/src/negative-control.ts': [
      "import { utils } from '@test/core';",
      'utils.notAUtility(); // error TS2339',
      '',
    ].join('\n'),
    ...Object.fromEntries(Object.entries(fixture).map(([rel, text]) => [`fixture/${rel}`, text])),
  });
  const tarball = pack(t, '@test/core', {
    'package.json': JSON.stringify(manifest),
    'dist/types/index.d.ts': declarations,
    ...files,
  });
  return () =>
    checkSdkConsumerTypes({
      tarballs: [tarball],
      ts,
      repoRoot: root,
      fixtureDir: path.join(root, 'fixture'),
      templateDir: path.join(root, 'template'),
    });
}

test('typed declarations pass all three checks', t => {
  const result = setUp(t)();
  assert.deepEqual(result.failures, []);
  assert.match(result.summary, /the negative control gave its 1 errors/);
  assert.match(result.summary, /1 declaration files of 1 packages hold/);
  assert.ok(!fs.existsSync(result.dir), 'the scratch project is removed');
});

test('declarations that fell back to any fail the negative control', t => {
  const result = setUp(t, { declarations: 'export declare const utils: any;\n' })();
  assert.deepEqual(result.failures, [
    'negative control: src/negative-control.ts:2 gave no TS2339. The type it checks is any, or ' +
      'the line no longer tests what it says.',
  ]);
});

test('an import that does not resolve in a declaration fails with skipLibCheck off', t => {
  const result = setUp(t, {
    declarations: [
      "import type { Missing } from 'missing-lib';",
      'export declare const utils: { size(thing: Missing): number };',
      '',
    ].join('\n'),
  })();
  // The template's skipLibCheck hides it: the fixture compiles.
  assert.equal(result.failures.length, 3, result.failures.join('\n'));
  assert.match(
    result.failures[0],
    /^declaration error: .*index\.d\.ts:1: TS2307: Cannot find module 'missing-lib'/
  );
  assert.match(result.failures[1], /cannot resolve 'missing-lib' to a declaration/);
  assert.match(result.failures[2], /undeclared dependency: .* import 'missing-lib'/);
});

test('a declaration that imports a package its manifest does not declare fails', t => {
  const result = setUp(t, { manifest: { ...MANIFEST, dependencies: {} } })();
  assert.match(result.failures.join('\n'), /TS2307: Cannot find module 'fake-lib'/);
  assert.match(
    result.failures.join('\n'),
    /undeclared dependency: the declarations of @test\/core import 'fake-lib' \(as in node_modules\/@test\/core\/dist\/types\/index\.d\.ts\)/
  );
});

test('a peer missing from the plugin cannot leak in from the workspace', t => {
  const result = setUp(t, {
    manifest: { ...MANIFEST, peerDependencies: { 'workspace-only': '^1' } },
    fixture: { 'src/peer.ts': "import type { Missing } from 'workspace-only';" },
  })();
  assert.match(
    result.failures.join('\n'),
    /peer\.ts:1: TS2307: Cannot find module 'workspace-only'/
  );
});

test('a broken re-export fails even when no fixture imports that entry', t => {
  const result = setUp(t, {
    files: {
      'dist/types/unvisited/index.d.ts': "export * from './missing';",
      'dist/types/extra.d.ts': "export type T = import('workspace-only').Missing;",
    },
  })();
  assert.match(result.failures.join('\n'), /unvisited\/index\.d\.ts.*missing/);
  assert.match(result.failures.join('\n'), /undeclared dependency: .* import 'workspace-only'/);
});

test('a declaration must resolve to types, even for a side-effect import', t => {
  const result = setUp(t, {
    files: {
      'dist/types/polyfill.d.ts': "import './shim.js';",
      'dist/types/shim.js': 'module.exports = {};',
    },
  })();
  assert.match(result.failures.join('\n'), /polyfill\.d\.ts.*shim\.js/);
});

test('a fixture that does not compile fails, and so does an unexpected error in the control', t => {
  const result = setUp(t, {
    fixture: {
      'src/use.ts':
        "import { utils } from '@test/core';\nexport const size: string = utils.size({ size: 1 });\n",
      'src/negative-control.ts': [
        "import { utils } from '@test/core';",
        'utils.notAUtility(); // error TS2339',
        'export const other: string = OTHER_ENV;',
        '',
      ].join('\n'),
    },
  })();
  assert.equal(result.failures.length, 2, result.failures.join('\n'));
  assert.match(
    result.failures[0],
    /the fixture does not compile: src\/negative-control\.ts:3: TS2304: Cannot find name 'OTHER_ENV'/
  );
  assert.match(result.failures[1], /the fixture does not compile: src\/use\.ts:2: TS2322/);
});

test('expectedErrors reads the error markers of a negative control', () => {
  const expected = expectedErrors(
    ['a.b(); // error TS2339', 'ok();', 'const x: number = "s"; //   error   TS2322  ', ''].join(
      '\n'
    )
  );
  assert.deepEqual(
    [...expected],
    [
      [1, 2339],
      [3, 2322],
    ]
  );
});
