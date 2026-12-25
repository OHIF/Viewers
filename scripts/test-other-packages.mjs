/**
 * Runs `test:unit:ci` of each workspace package that has no jest.config.js.
 *
 * The root Jest run tests every package that has a jest.config.js, with shared workers
 * and one cache. The other packages bring their own runner (create-ohif uses
 * `node --test`, a new plugin uses vitest) or have no tests yet.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_ROOTS } from './workspace-packages.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const packages = PACKAGE_ROOTS.flatMap(root =>
  readdirSync(path.join(repoRoot, root)).map(name => `${root}/${name}`)
).filter(
  dir =>
    existsSync(path.join(repoRoot, dir, 'package.json')) &&
    !existsSync(path.join(repoRoot, dir, 'jest.config.js'))
);

const { status } = spawnSync(
  'pnpm',
  ['-r', ...packages.map(dir => `--filter=./${dir}`), 'run', 'test:unit:ci'],
  { cwd: repoRoot, stdio: 'inherit', shell: process.platform === 'win32' }
);
process.exit(status ?? 1);
