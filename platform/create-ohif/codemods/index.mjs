// Runs the OHIF codemods on files and folders. Each release of OHIF that needs
// source changes has a folder here (ohif-<version>/) that exports `version` and
// `migrate(files)`; add it to RELEASES. A codemod finds nothing to do in code
// that it, or a person, already migrated, so every release runs each time.
import fs from 'node:fs';
import path from 'node:path';
import * as ohif315 from './ohif-3.15/index.mjs';
import { SOURCE_FILE } from './source.mjs';

export { SOURCE_FILE };

const RELEASES = [ohif315];

/** The release that the codemods bring the source to. */
export const TARGET = RELEASES.at(-1).version;

const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'build', 'coverage']);

/** The source files at a path. Dependencies, builds and dot folders are left out. */
export function sourceFiles(target) {
  if (!fs.statSync(target).isDirectory()) {
    return [target];
  }
  return fs.readdirSync(target, { withFileTypes: true }).flatMap(entry => {
    const entryPath = path.join(target, entry.name);
    if (entry.isDirectory()) {
      return entry.name.startsWith('.') || SKIPPED_FOLDERS.has(entry.name)
        ? []
        : sourceFiles(entryPath);
    }
    return entry.isFile() && SOURCE_FILE.test(entry.name) ? [entryPath] : [];
  });
}

/** The folder of the nearest package.json above a file, else the file's folder. */
function packageOf(file) {
  let folder = path.dirname(file);
  while (!fs.existsSync(path.join(folder, 'package.json'))) {
    const parent = path.dirname(folder);
    if (parent === folder) {
      return path.dirname(file);
    }
    folder = parent;
  }
  return folder;
}

/**
 * Migrates the source files at the given paths, and writes them unless `dryRun`.
 *
 * @param {string[]} targets Files or folders.
 * @param {{ dryRun?: boolean }} [options]
 * @returns {{ entries: { kind: 'rewrite' | 'flag', file: string, line: number,
 *   message: string }[], filesRead: number, filesChanged: number,
 *   usesCornerstone: boolean }} `line` is a line of the file as it is on disk
 *   after the call.
 */
export function runCodemods(targets, { dryRun = false } = {}) {
  const files = new Map();
  const entries = [];
  for (const target of targets) {
    for (const found of sourceFiles(path.resolve(target))) {
      const file = fs.realpathSync(found);
      const bytes = fs.readFileSync(file);
      const text = bytes.toString('utf8');
      if (Buffer.from(text).equals(bytes)) {
        files.set(file, text);
      } else if (!entries.some(entry => entry.file === file)) {
        // Written back, a character of another encoding would be lost.
        const message = 'the file is not UTF-8, so nothing in it was changed or checked';
        entries.push({ kind: 'flag', file, line: 1, message });
      }
    }
  }

  let filesChanged = 0;
  for (const paths of Map.groupBy(files.keys(), packageOf).values()) {
    const texts = new Map(paths.map(file => [file, files.get(file)]));
    for (const release of RELEASES) {
      const input = [...texts].map(([file, text]) => ({ path: file, text }));
      for (const { path: file, text, entries: found } of release.migrate(input)) {
        texts.set(file, text);
        for (const { kind, line, newLine, message } of found) {
          entries.push({ kind, file, line: dryRun ? line : newLine, message });
        }
      }
    }
    for (const [file, text] of texts) {
      if (text !== files.get(file)) {
        filesChanged += 1;
        if (!dryRun) {
          fs.writeFileSync(file, text);
        }
      }
    }
  }
  entries.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return {
    entries,
    filesRead: files.size,
    filesChanged,
    usesCornerstone: [...files.values()].some(text => /['"]@cornerstonejs\//.test(text)),
  };
}
