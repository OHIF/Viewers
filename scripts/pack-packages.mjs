/**
 * Packs every published package once, into one folder, and writes a list of
 * what it packed next to the files:
 *
 *   node scripts/pack-packages.mjs --out <folder>
 *
 * The folder then holds one .tgz per package and tarball-list.json. The
 * packed files are what goes to npm: verify-tarballs.mjs checks them, and
 * publish-package.mjs uploads them, in a job that neither installs nor builds.
 *
 * The list holds what pnpm reported for each file (its name, the package and
 * the version) and a checksum of the file, so nothing has to guess a file name.
 * readPackedPackages() reads the list and checks each file against its
 * checksum.
 *
 * What the checksums are for:
 * - An accident: a file that was damaged or cut short on its way between jobs.
 * - A mix-up: a file left from another run, or of another version.
 * - One set of files: the files verify-tarballs.mjs checked are, byte for byte,
 *   the files publish-package.mjs uploads.
 *
 * What they are not for: security. The job that packs writes the files and the
 * list, so code that could change a file there could change the list to match.
 * The checksums do not guard against a compromised build. The frozen lockfile,
 * minimumReleaseAge and the dependency audit guard the build, and the job that
 * builds holds no right to publish or to push.
 *
 * Pack after the build: `pnpm pack` takes the dist folders as they are.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { readPublishablePackages } from './workspace-packages.mjs';

/** The name of the list, inside the folder of packed files. */
export const TARBALL_LIST = 'tarball-list.json';

/** The checksum of a file, in the form npm uses: `sha512-<base64>`. */
export function fileIntegrity(filePath) {
  const hash = crypto.createHash('sha512').update(fs.readFileSync(filePath)).digest('base64');
  return `sha512-${hash}`;
}

/**
 * Runs pnpm, and throws when it fails. The error carries everything pnpm
 * printed, when `capture` is true: npm's answer to an upload is in there.
 *
 * @param {string[]} args
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {boolean} [options.capture] True returns what pnpm printed. False
 *   lets pnpm print to the terminal, or to the log of a workflow run.
 * @returns {string} What pnpm printed, when `capture` is true.
 */
export function runPnpm(args, { cwd, capture = true } = {}) {
  const options = { cwd, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' };
  // On Windows pnpm is a .cmd file, which only a shell can start. The shell
  // reads the command as one line of text, so every argument is quoted: a
  // space, & or ^ in a folder name then stays part of the name.
  const result =
    process.platform === 'win32'
      ? spawnSync(['pnpm', ...args.map(arg => `"${arg}"`)].join(' '), {
          ...options,
          shell: true,
        })
      : spawnSync('pnpm', args, options);
  if (result.status !== 0) {
    const detail =
      [result.stdout, result.stderr]
        .map(text => (text || '').trim())
        .filter(Boolean)
        .join('\n') || String(result.error || '');
    throw new Error(`pnpm ${args[0]} failed${detail ? `: ${detail}` : ` (exit ${result.status})`}`);
  }
  return result.stdout;
}

// Runs `pnpm pack` for one package and returns pnpm's report of it.
// `pnpm pack` applies the same changes to the manifest as `pnpm publish` does:
// the publishConfig overrides, and exact versions for workspace:* references.
function pnpmPack(packageDir, outDir) {
  try {
    return JSON.parse(
      runPnpm(['pack', '--pack-destination', outDir, '--json'], { cwd: packageDir })
    );
  } catch (error) {
    throw new Error(`In ${packageDir}: ${error.message}`);
  }
}

/**
 * Packs every published package into `outDir`, and writes the list.
 *
 * @param {string} outDir An empty or missing folder.
 * @param {object} [options]
 * @param {string} [options.rootDir] The repository root.
 * @param {(packageDir: string, outDir: string) => { name: string, version: string, filename: string }} [options.pack]
 *   Packs one package. Tests replace it.
 * @returns {{ version: string, packages: object[] }} The list, as written.
 */
export function packPackages(outDir, { rootDir = process.cwd(), pack = pnpmPack } = {}) {
  const out = path.resolve(outDir);
  fs.mkdirSync(out, { recursive: true });
  // A file left from another run would travel with this release.
  if (fs.readdirSync(out).length) {
    throw new Error(`The folder ${out} is not empty. Pack into an empty folder.`);
  }

  const packages = readPublishablePackages(rootDir);
  const versions = [...new Set(packages.map(pkg => pkg.version))];
  if (versions.length !== 1) {
    throw new Error(`The published packages carry more than one version: ${versions.join(', ')}.`);
  }

  const packed = packages.map(({ dir, name, version }) => {
    const report = pack(path.join(rootDir, dir), out);
    // pnpm packed what the workspace holds, so the two must agree.
    if (report.name !== name || report.version !== version) {
      throw new Error(
        `pnpm packed ${report.name}@${report.version} in ${dir}, but the workspace holds ` +
          `${name}@${version} there.`
      );
    }
    const filePath = path.resolve(out, report.filename);
    if (path.dirname(filePath) !== out || !fs.existsSync(filePath)) {
      throw new Error(
        `pnpm reported ${report.filename} for ${name}, which is not a file in ${out}.`
      );
    }
    return {
      name,
      version,
      dir,
      file: path.basename(filePath),
      integrity: fileIntegrity(filePath),
      size: fs.statSync(filePath).size,
    };
  });

  const list = { version: versions[0], packages: packed };
  fs.writeFileSync(path.join(out, TARBALL_LIST), JSON.stringify(list, null, 2) + '\n');
  return list;
}

/**
 * Reads the list of a folder of packed files, and checks every file against
 * it: the file is there, and its checksum is the one the list holds. A file
 * that changed after it was packed is an error. The top of this file says what
 * this check is for, and what it is not for.
 *
 * @returns {{ version: string, packages: object[] }} The list. Each package
 *   also has `path`, the full path of its file.
 */
export function readPackedPackages(packedDir) {
  const dir = path.resolve(packedDir);
  const listPath = path.join(dir, TARBALL_LIST);
  if (!fs.existsSync(listPath)) {
    throw new Error(`${listPath} is missing. Run scripts/pack-packages.mjs first.`);
  }
  const list = JSON.parse(fs.readFileSync(listPath, 'utf8'));

  const packages = list.packages.map(entry => {
    // The list names files of its own folder only.
    if (entry.file !== path.basename(entry.file)) {
      throw new Error(`The list names "${entry.file}", which is not a plain file name.`);
    }
    const filePath = path.join(dir, entry.file);
    if (!fs.existsSync(filePath)) {
      throw new Error(`${entry.file}, the packed file of ${entry.name}, is missing from ${dir}.`);
    }
    const integrity = fileIntegrity(filePath);
    if (integrity !== entry.integrity) {
      throw new Error(
        `${entry.file} is not the file that was packed for ${entry.name}@${entry.version}: ` +
          'its checksum differs from the one in the list.'
      );
    }
    return { ...entry, path: filePath };
  });

  return { version: list.version, packages };
}

// Runs only when this file is the script, not when another file imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: { out: { type: 'string' } } });
    if (!values.out) {
      throw new Error('Name the folder to pack into: --out <folder>');
    }
    const list = packPackages(values.out);
    for (const pkg of list.packages) {
      console.log(`Packed ${pkg.name}@${pkg.version} -> ${pkg.file} (${pkg.size} bytes)`);
    }
    console.log(`Wrote ${TARBALL_LIST} for ${list.packages.length} packages of ${list.version}.`);
  } catch (error) {
    console.error(`Could not pack the packages: ${error.message}`);
    process.exit(1);
  }
}
