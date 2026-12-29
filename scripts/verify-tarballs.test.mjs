import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Importing the script checks nothing and packs nothing: it runs only as the
// script.
import { packedTypesProblems } from './verify-tarballs.mjs';
import { PUBLISH_DIRS } from './workspace-packages.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { publishedSdkPackages } = require('../.rspack/pluginExternals.js');

test('a manifest whose types entries name declarations has no problem', () => {
  assert.deepEqual(
    packedTypesProblems({
      types: 'dist/types/index.d.ts',
      exports: {
        '.': { types: './dist/types/index.d.ts', default: './dist/a.umd.js' },
        './tailwind.config': './tailwind.config.js',
        './lib/*': { types: './dist/types/lib/*.d.ts', default: './src/lib/*.ts' },
      },
    }),
    []
  );
  assert.deepEqual(packedTypesProblems({ types: 'dist/types/index.d.ts' }), []);
});

test('types that name a source, or nothing, is a problem', () => {
  assert.match(
    packedTypesProblems({})[0],
    /packed types is null: it must name the root declaration/
  );
  // The type-only barrel of the sources, as the packages had it.
  assert.match(
    packedTypesProblems({ types: 'src/types/index.ts' })[0],
    /packed types is "src\/types\/index\.ts"/
  );
});

test('an exports entry that leads to TypeScript source needs a types condition, first', () => {
  const problems = packedTypesProblems({
    types: 'dist/types/index.d.ts',
    exports: {
      '.': './dist/a.umd.js',
      './types': './src/types/index.ts',
      './lib/*': { default: './src/lib/*.ts' },
      './components/*': { default: './src/c/*.tsx', types: './dist/types/c/*.d.ts' },
      './old': { types: './src/old.ts', default: './dist/old.js' },
    },
  });
  assert.deepEqual(problems, [
    "exports['.'] is './dist/a.umd.js' with no types condition: TypeScript consumers get no declarations",
    "exports['./types'] is './src/types/index.ts' with no types condition: TypeScript consumers would compile the source",
    "exports['./lib/*'] has no types condition that names a .d.ts file",
    "exports['./components/*']: the types condition must come first, or TypeScript takes 'default'",
    "exports['./old'] has no types condition that names a .d.ts file",
  ]);
});

test('every published SDK package builds its declarations and publishes them as its types', () => {
  const sdk = PUBLISH_DIRS.map(dir => ({
    dir,
    manifest: JSON.parse(fs.readFileSync(path.join(repoRoot, dir, 'package.json'), 'utf8')),
  })).filter(({ manifest }) => publishedSdkPackages.includes(manifest.name));
  assert.equal(sdk.length, publishedSdkPackages.length);

  for (const { manifest } of sdk) {
    const { name, publishConfig = {}, scripts = {} } = manifest;
    // What `pnpm pack` writes: these publishConfig fields over the others.
    const packed = { ...manifest };
    for (const field of ['types', 'typings', 'exports']) {
      if (field in publishConfig) {
        packed[field] = publishConfig[field];
      }
    }
    assert.deepEqual(packedTypesProblems(packed), [], name);
    assert.equal(packed.types, 'dist/types/index.d.ts', name);
    assert.equal(scripts['build:types'], 'node ../../scripts/build-declarations.mjs', name);
    // The package build, which CI and the release run, writes them.
    const build = scripts['build:package'] ?? scripts['build:package-1'];
    assert.match(build, /&& pnpm run build:types$/, name);
  }
});
