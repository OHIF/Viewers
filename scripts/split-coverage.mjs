/**
 * Writes the coverage reports of single packages from the one coverage report of the
 * root Jest run.
 *
 * Codecov gets the coverage of platform/app and platform/core as two reports. One Jest
 * run tests all packages, so its report has the files of both.
 *
 * Usage: node scripts/split-coverage.mjs platform/app platform/core
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The versions that Jest itself writes its reports with.
const require = createRequire(createRequire(import.meta.url).resolve('jest'));
const requireFromReporters = createRequire(require.resolve('@jest/reporters'));
const { createCoverageMap } = requireFromReporters('istanbul-lib-coverage');
const { createContext } = requireFromReporters('istanbul-lib-report');
const reports = requireFromReporters('istanbul-reports');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const all = JSON.parse(readFileSync(path.join(repoRoot, 'coverage/coverage-final.json'), 'utf8'));

for (const name of process.argv.slice(2)) {
  const root = path.join(repoRoot, name);
  const files = Object.entries(all).filter(([file]) => file.startsWith(root + path.sep));
  if (!files.length) {
    console.error(`coverage/coverage-final.json has no file of ${name}`);
    process.exit(1);
  }
  const context = createContext({
    dir: path.join(root, 'coverage'),
    coverageMap: createCoverageMap(Object.fromEntries(files)),
  });
  for (const format of ['clover', 'lcovonly']) {
    reports.create(format, { projectRoot: root }).execute(context);
  }
  console.log(`${name}: ${files.length} files`);
}
