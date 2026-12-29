// The externals check in the templates' .rspack/rspack.prod.js. A loaded
// plugin reads every external from window[<import path>], and the host sets
// those globals by package name only (react/jsx-runtime aside), so an external
// subpath import must stop the build rather than load as undefined.
//
// The first tests call the check each template registers. The build test
// compiles a scaffolded mode with the checkout's @rspack/core (the repo root
// node_modules, linked into the scaffold in place of `pnpm install`), so it is
// skipped where the checkout has none installed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const bin = fileURLToPath(new URL('../bin/create-ohif.mjs', import.meta.url));
const repoNodeModules = fileURLToPath(new URL('../../../node_modules', import.meta.url));
const { hostSharedPackages } = require('../../../.rspack/pluginExternals.js');

// Calls the check with one request and returns the error it reports, or null.
function check(guard, request) {
  let answer;
  guard({ request, contextInfo: { issuer: '/plugin/src/index.ts' } }, (error, value) => {
    answer = { error, value };
  });
  assert.ok(answer, `the check answers ${request} synchronously`);
  assert.equal(answer.value, undefined, 'the check never makes an external itself');
  return answer.error ?? null;
}

const STOPS = [
  '@cornerstonejs/core/utilities',
  '@cornerstonejs/tools/enums',
  '@ohif/extension-cornerstone/types',
  '@ohif/ui-next/lib/utils',
  'gl-matrix/esm/vec3',
  '@kitware/vtk.js/Rendering/Core/Actor',
];
const PASSES = [
  // Every package the host shares, react/jsx-runtime included.
  ...hostSharedPackages,
  // A plugin the host shares once it has loaded.
  '@ohif/extension-measurement-tracking',
  // Not externals: bundled, or resolved by the bundler as usual.
  './id',
  '../package.json',
  'react-dom/client',
  'react/jsx-dev-runtime',
];

for (const tpl of ['extension', 'mode']) {
  test(`templates/${tpl}: the externals check stops the build only on an external subpath`, () => {
    const config = require(`../templates/${tpl}/_rspack/rspack.prod.js`);
    const [guard, ...contract] = config.externals;
    assert.equal(typeof guard, 'function', 'the check comes first');
    const vendored = require(`../templates/${tpl}/_rspack/pluginExternals.js`);
    assert.deepEqual(
      contract.map(String),
      vendored.map(String),
      'the contract list follows unchanged'
    );

    for (const request of STOPS) {
      const error = check(guard, request);
      assert.ok(error, `${request} stops the build`);
      assert.ok(
        error.message.startsWith(`"${request}" would be undefined in the viewer`),
        error.message
      );
      assert.equal(error.stack, error.message, 'reported without a stack');
    }
    for (const request of PASSES) {
      assert.equal(check(guard, request), null, `${request} passes`);
    }
  });
}

// Runs the scaffold's own build config with rspack's API in a child process
// and returns the error messages (with the module each names).
function build(dir) {
  const script = `
    const rspack = require('@rspack/core');
    const compiler = rspack(require(process.argv[1]));
    compiler.run((error, stats) => {
      const errors = error
        ? [{ message: String(error) }]
        : stats.toJson({ all: false, errors: true }).errors.map(e => ({
            message: e.message,
            moduleName: e.moduleName,
          }));
      console.log(JSON.stringify(errors));
      compiler.close(() => process.exit(0));
    });`;
  const result = spawnSync(
    process.execPath,
    ['-e', script, path.join(dir, '.rspack', 'rspack.prod.js')],
    { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' } }
  );
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  return JSON.parse(result.stdout.trim().split('\n').pop());
}

test(
  'a scaffolded mode builds with bare and type-only imports and stops on a subpath import',
  { skip: !fs.existsSync(path.join(repoNodeModules, '@rspack', 'core', 'package.json')) },
  t => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'coh-guard-'));
    // Removes the scaffold and its link to the checkout's node_modules (the
    // link itself, not what it points at).
    t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
    const made = spawnSync(
      process.execPath,
      [bin, 'guard-mode', '--template', 'mode', '--yes', '--dir', parent],
      { encoding: 'utf8' }
    );
    assert.equal(made.status, 0, made.stderr);
    const dir = path.join(parent, 'guard-mode');
    fs.symlinkSync(repoNodeModules, path.join(dir, 'node_modules'), 'junction');
    const write = (rel, lines) => fs.writeFileSync(path.join(dir, rel), lines.join('\n') + '\n');
    const indexPath = path.join(dir, 'src', 'index.ts');
    const index = fs.readFileSync(indexPath, 'utf8');

    // The typed-API setup's declaration file and type-only subpath imports are
    // erased; bare imports stay externals.
    write('src/ohif.d.ts', ["import type {} from '@ohif/extension-cornerstone/types';"]);
    write('src/probe.ts', [
      "import type { Types } from '@ohif/extension-cornerstone/types';",
      "import { type IImage } from '@cornerstonejs/core/types';",
      "import { utilities } from '@cornerstonejs/core';",
      "import { jsx } from 'react/jsx-runtime';",
      'export const probe = [utilities, jsx];',
      'export type Probe = Types.ViewportState | IImage;',
    ]);
    fs.writeFileSync(indexPath, `${index}\nexport { probe } from './probe';\n`);
    assert.deepEqual(build(dir), []);

    const window = {
      '@cornerstonejs/core': { utilities: { name: 'host utilities' } },
      'react/jsx-runtime': { jsx: () => null },
    };
    window.self = window;
    vm.runInNewContext(fs.readFileSync(path.join(dir, 'dist', 'index.umd.js'), 'utf8'), window);
    assert.equal(window['guard-mode'].default.id, 'guard-mode');
    assert.equal(window['guard-mode'].probe[0].name, 'host utilities');

    // A runtime subpath import stops the build and names the importing file.
    write('src/subpath.ts', [
      "import { utilities } from '@cornerstonejs/core/utilities';",
      'export const subpathUtilities = utilities;',
    ]);
    fs.writeFileSync(indexPath, `${index}\nexport { subpathUtilities } from './subpath';\n`);
    const errors = build(dir);
    assert.equal(errors.length, 1, JSON.stringify(errors));
    assert.ok(
      errors[0].message.includes(
        '"@cornerstonejs/core/utilities" would be undefined in the viewer'
      ),
      errors[0].message
    );
    assert.match(errors[0].moduleName, /src\/subpath\.ts$/);
  }
);
