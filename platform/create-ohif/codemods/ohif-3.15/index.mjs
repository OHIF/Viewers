// OHIF 3.14 -> 3.15 (Cornerstone 6).
import path from 'node:path';
import { keyName, Source } from '../source.mjs';
import appConfig from './app-config.mjs';
import modes, { MODE_EXPORTS } from './modes.mjs';
import protocols from './protocols.mjs';
import { definedCommands, flagRemoved, REMOVED_NAMES } from './removed.mjs';
import services from './services.mjs';

export const version = '3.15';

/**
 * The changes with one right answer. Each edits a site only when the code shows
 * every value that the answer depends on, and flags it otherwise. `when` is the
 * text a file must have for `run` to read it.
 *
 * Calls into @cornerstonejs/* are left to the codemods of Cornerstone3D
 * (cornerstone-migrate of @cornerstonejs/codemods).
 */
const REWRITES = [...modes, ...protocols, ...appConfig, ...services];

/** The text that a file must have for this release to read it. */
const isAffected = text => REMOVED_NAMES.test(text) || REWRITES.some(({ when }) => when.test(text));

const MODES = new Map(
  Object.entries(MODE_EXPORTS).map(([name, text]) => [name, new Source(`${name}.js`, text)])
);

/** Finds what a file imports from the modes of 3.14, or from a file of its own package. */
function exportFinder(sources) {
  return (from, name, { file }) => {
    let source = MODES.get(from);
    if (from.startsWith('.')) {
      const target = path.resolve(path.dirname(file), from);
      const names = [target, target.replace(/\.[cm]?jsx?$/, ''), path.join(target, 'index')];
      source = sources.find(({ file: other }) =>
        names.some(start => other === start || other.replace(/\.[cm]?[jt]sx?$/, '') === start)
      );
    }
    const declaration = source?.exportOf(name);
    return declaration && { source, declaration };
  };
}

/**
 * Migrates the files of one package.
 *
 * @param {{ path: string, text: string }[]} files
 * @returns {{ path: string, text: string, entries: object[] }[]} The files that
 *   changed or have something to report.
 */
export function migrate(files) {
  const results = [];
  const sources = [];
  const exported = exportFinder(sources);
  for (const file of files) {
    if (!isAffected(file.text) && !file.text.includes('getViewportModule')) {
      continue;
    }
    try {
      sources.push(new Source(file.path, file.text, { exported, files: sources }));
    } catch (error) {
      results.push({ ...file, entries: [unreadable(error)] });
    }
  }

  const ownCommands = new Set(sources.flatMap(definedCommands));
  for (const source of sources) {
    for (const { when, run } of REWRITES) {
      if (when.test(source.text)) {
        run(source);
      }
    }
    flagRemoved(source, ownCommands);
  }
  flagSilentViewports(files, sources);

  results.push(...sources.map(source => source.result()));
  return results.filter(({ entries }) => entries.length > 0);
}

function unreadable(error) {
  const line = error.loc?.line ?? 1;
  return {
    kind: 'flag',
    line,
    newLine: line,
    message: `the file could not be read (${error.message.split('\n')[0]}), so nothing in it was changed or checked`,
  };
}

// The grid waits for every pane, so one viewport component that never calls
// onViewportReady holds back a protocol's commands without an error. A wrapper
// around the Cornerstone viewport passes the prop on.
function flagSilentViewports(files, sources) {
  if (files.some(({ text }) => /\bonViewportReady\b|\bOHIFCornerstoneViewport\b/.test(text))) {
    return;
  }
  for (const source of sources) {
    for (const property of source.all('ObjectProperty')) {
      const getter = source.ancestor(
        property,
        node => (node.id?.name ?? keyName(node)) === 'getViewportModule'
      );
      if (keyName(property) === 'component' && getter) {
        source.flag(
          property,
          'this package registers a viewport and never calls onViewportReady. The component must call that prop once it shows the current assignment, or a layout is never ready'
        );
      }
    }
  }
}
