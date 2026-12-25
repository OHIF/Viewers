// scripts/build-declarations.mjs
//
// The declaration build of a published SDK package. It writes dist/types: the
// .d.ts files that the `types` entries of the package's publishConfig name, so
// that a plugin written in TypeScript compiles against the package's public
// API, values and types, without compiling the package's sources.
//
//   node ../../scripts/build-declarations.mjs   In a package: its build:types.
//   node scripts/build-declarations.mjs <dir>   From the root of the repository.
//
// What it does, and why it is a script and not `tsc -p`:
//
// 1. One declaration per source file of src/ (tests and mocks left out), at
//    the same path under dist/types: src/a/b.tsx gives dist/types/a/b.d.ts.
//    JavaScript sources get theirs from the code and its JSDoc.
//
// 2. The compiler options are those of the repository's tsconfig.json, so the
//    declarations say what the repository's own type check sees. Two things
//    differ. The published SDK packages resolve to their sources, and nothing
//    else that tsconfig.json aliases does: an app alias (@state, @ohif/app) or a
//    repository path (platform/...) stays unresolved here, so app code can
//    never reach a published declaration. And no global type package is loaded
//    (`types: []`): a browser plugin has no @types/node or @types/jest.
//
// 3. The module specifiers of each declaration are rewritten to what a
//    consumer resolves. A file of the package stays relative. A file of
//    another SDK package becomes that package's name, for its root types, or
//    the subpath of its published exports that leads to the declaration
//    (<name>/dist/types/<path> for a package with no exports map). Anything
//    else (app code, another workspace package, an unresolved module, a path
//    into node_modules) is a problem. Side-effect imports of styles and assets
//    are dropped: they hold no types.
//
// 4. The public graph is every declaration reachable from the package's types
//    entries, through the other SDK packages too. It must be whole. Every file
//    in it was emitted (TypeScript skips the declaration of a file with a
//    declaration error), its specifiers map, and its source resolves every code
//    import: an unresolved import types its binding as any, and an inferred
//    type then says any without an error. Every augmentation of the AppTypes
//    namespace in the package must be in the graph of the root entry, or a
//    consumer loses it.
//
// 5. A file outside the public graph whose specifiers do not map is left out,
//    and listed. Nothing at all is written when the public graph has a
//    problem: dist/types is removed, and the command fails.
//
// Type errors inside function bodies do not change a declaration, and are the
// business of the repository's type check, not of this build.
//
// The TypeScript is the workspace's (node_modules/typescript).

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { readWorkspacePackages } from './workspace-packages.mjs';

const scriptRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Where a package's declarations go, relative to the package. */
export const OUT_DIR = 'dist/types';

// Basenames of test files: a.test.ts, a.spec.js, a.draft-test.js.
const TEST_FILE = /(^|[.\-_])(test|spec)\.[jt]sx?$/;
const SOURCE_FILE = /\.(d\.ts|tsx?|jsx?)$/;
// The extension TypeScript picks when two files differ only by extension.
const RESOLUTION_ORDER = ['.ts', '.tsx', '.d.ts', '.js', '.jsx'];
const SKIPPED_DIRS = new Set(['__tests__', '__mocks__', 'node_modules']);
// Imports a bundler turns into styles, URLs or strings. They have no types.
const ASSET =
  /\.(css|scss|sass|less|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|wasm)(\?.*)?$/i;
// Diagnostics of an import that did not resolve.
const UNRESOLVED_IMPORT = new Set([2307, 2792, 2732]);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function isRelative(specifier) {
  return /^\.\.?(\/|$)/.test(specifier);
}

function packageNameOf(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function extensionOf(file) {
  return file.endsWith('.d.ts') ? '.d.ts' : path.extname(file);
}

function stripExtension(file) {
  const ext = extensionOf(file);
  return ext ? file.slice(0, -ext.length) : file;
}

/** The workspace's TypeScript. */
export function loadTypeScript(repoRoot = scriptRepoRoot) {
  const require = createRequire(path.join(repoRoot, 'package.json'));
  let ts;
  try {
    ts = require('typescript');
  } catch (error) {
    throw new Error(
      `TypeScript is not installed in ${path.join(repoRoot, 'node_modules')}: run pnpm install. ` +
        `(${error.message})`
    );
  }
  if (!ts.version?.startsWith('5.') || typeof ts.createProgram !== 'function') {
    throw new Error(
      'Building and checking SDK types requires the TypeScript 5 compiler API. Run pnpm install at the repository root.'
    );
  }
  return ts;
}

/**
 * The published SDK packages, as `{ name, dir }` with `dir` relative to the
 * repository: publishedSdkPackages of .rspack/pluginExternals.js, found in the
 * directories of scripts/publish-dirs.json.
 */
export function loadSdkPackages(repoRoot = scriptRepoRoot) {
  const require = createRequire(path.join(repoRoot, 'package.json'));
  const { publishedSdkPackages } = require('./.rspack/pluginExternals.js');
  const dirs = readJson(path.join(repoRoot, 'scripts', 'publish-dirs.json'));
  const packages = [];
  for (const dir of dirs) {
    const manifest = readJson(path.join(repoRoot, dir, 'package.json'));
    if (publishedSdkPackages.includes(manifest.name)) {
      packages.push({ name: manifest.name, dir });
    }
  }
  return packages;
}

function typesTargetOf(value) {
  if (typeof value === 'string') {
    return value.endsWith('.d.ts') ? value : undefined;
  }
  if (value && typeof value === 'object' && typeof value.types === 'string') {
    return value.types;
  }
  return undefined;
}

/**
 * The types entries of a manifest's publishConfig, the fields `pnpm pack`
 * writes into the published manifest: `[{ subpath, rel }]`, where `rel` is the
 * path under dist/types without `.d.ts` (it may hold the `*` of a pattern), and
 * `problems` for a types target outside dist/types.
 */
export function publishedTypesEntries(manifest) {
  const config = manifest.publishConfig || {};
  const entries = [];
  const problems = [];
  const add = (subpath, target) => {
    const normalized = target.replace(/^\.\//, '');
    if (!normalized.startsWith(`${OUT_DIR}/`) || !normalized.endsWith('.d.ts')) {
      problems.push(`the types of '${subpath}' (${target}) is not a .d.ts file in ${OUT_DIR}`);
      return;
    }
    entries.push({ subpath, rel: normalized.slice(OUT_DIR.length + 1, -'.d.ts'.length) });
  };
  if (config.exports && typeof config.exports === 'object') {
    for (const [subpath, value] of Object.entries(config.exports)) {
      const target = typesTargetOf(value);
      if (target) {
        add(subpath, target);
      }
    }
  }
  const rootTypes = config.types ?? config.typings;
  if (typeof rootTypes === 'string') {
    const root = entries.find(entry => entry.subpath === '.');
    if (!root) {
      add('.', rootTypes);
    } else if (`${OUT_DIR}/${root.rel}.d.ts` !== rootTypes.replace(/^\.\//, '')) {
      problems.push(`publishConfig.types (${rootTypes}) and the types of exports['.'] differ`);
    }
  }
  return { entries, problems };
}

/** Lists the source files of a package's src, tests left out, sorted. */
export function listSourceFiles(srcDir) {
  const files = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) {
          walk(full);
        }
      } else if (SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) {
        files.push(full);
      }
    }
  };
  walk(srcDir);
  return files.sort();
}

// Two sources that differ only by extension (index.ts next to index.tsx) would
// write the same declaration. Keep the one an import resolves to.
function dedupeByOutput(files) {
  const byOutput = new Map();
  for (const file of files) {
    const key = stripExtension(file);
    if (!byOutput.has(key)) {
      byOutput.set(key, []);
    }
    byOutput.get(key).push(file);
  }
  const kept = [];
  const shadowed = [];
  for (const group of byOutput.values()) {
    group.sort(
      (a, b) => RESOLUTION_ORDER.indexOf(extensionOf(a)) - RESOLUTION_ORDER.indexOf(extensionOf(b))
    );
    kept.push(group[0]);
    shadowed.push(...group.slice(1).map(file => ({ file, by: group[0] })));
  }
  return { kept: kept.sort(), shadowed };
}

function findSource(srcDir, rel) {
  for (const ext of RESOLUTION_ORDER) {
    const file = path.join(srcDir, rel + ext);
    if (fs.existsSync(file)) {
      return file;
    }
  }
  return undefined;
}

function describePackage(repoRoot, { name, dir }, realpath) {
  const abs = realpath(path.resolve(repoRoot, dir));
  const manifest = readJson(path.join(abs, 'package.json'));
  const src = path.join(abs, 'src');
  const { entries, problems } = publishedTypesEntries(manifest);
  const root = entries.find(entry => entry.subpath === '.');
  // The root source: the source of the root types entry, else the module field
  // of the working tree (src/index.ts), which is what the workspace imports.
  let rootSource = root ? findSource(src, root.rel) : undefined;
  if (!rootSource && typeof manifest.module === 'string' && manifest.module.startsWith('src/')) {
    rootSource = path.join(abs, manifest.module);
  }
  return {
    name,
    dir: abs,
    src,
    manifest,
    entries,
    entryProblems: problems,
    rootRel: root ? root.rel : undefined,
    rootSource,
  };
}

function readCompilerOptions(ts, repoRoot) {
  const configPath = path.join(repoRoot, 'tsconfig.json');
  const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
  if (error) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }
  const parsed = ts.parseJsonConfigFileContent(
    { compilerOptions: config.compilerOptions || {}, files: [] },
    ts.sys,
    repoRoot,
    undefined,
    configPath
  );
  const errors = parsed.errors.filter(d => d.code !== 18002); // "files list is empty"
  if (errors.length) {
    throw new Error(
      errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n')
    );
  }
  return parsed.options;
}

/**
 * Builds the declarations of one SDK package in memory.
 *
 * @param {object} options
 * @param {string} options.repoRoot
 * @param {string} options.packageDir The package to build.
 * @param {object} options.ts The TypeScript module.
 * @param {{ name: string, dir: string }[]} options.sdkPackages Every published
 *   SDK package, with `dir` relative to the repository.
 * @returns {{
 *   name: string,
 *   files: Map<string, string>,
 *   problems: string[],
 *   notes: string[],
 *   stats: { sources: number, emitted: number, publicGraph: number, otherPackages: string[] },
 * }} `files` maps paths under dist/types to their text. It is complete only
 *   when `problems` is empty.
 */
export function buildDeclarations({ repoRoot, packageDir, ts, sdkPackages }) {
  const realpath = file => (ts.sys.realpath ? ts.sys.realpath(file) : file);
  const packages = sdkPackages.map(pkg => describePackage(repoRoot, pkg, realpath));
  const pkg = packages.find(candidate => candidate.dir === realpath(path.resolve(packageDir)));
  if (!pkg) {
    throw new Error(
      `${packageDir} is not a published SDK package (${packages.map(p => p.name).join(', ')})`
    );
  }

  const problems = [...pkg.entryProblems];
  const notes = [];
  if (!pkg.rootRel) {
    problems.push(
      "publishConfig names no root types: set publishConfig.types (and the types of exports['.'] " +
        `when there is an exports map) to ./${OUT_DIR}/index.d.ts`
    );
  }

  const relToRepo = file => toPosix(path.relative(repoRoot, file));
  const workspaceDirs = readWorkspacePackages(repoRoot).map(
    ({ dir }) => realpath(path.join(repoRoot, dir)) + path.sep
  );
  const ownerOf = file => packages.find(candidate => file.startsWith(candidate.src + path.sep));
  const outputRel = (owner, file) => toPosix(stripExtension(path.relative(owner.src, file)));
  const keyOf = (owner, rel) => `${owner.name}:${rel}`;

  const paths = {};
  for (const candidate of packages) {
    if (candidate.rootSource) {
      paths[candidate.name] = [candidate.rootSource];
    }
    paths[`${candidate.name}/*`] = [`${candidate.dir}/*`];
  }
  const options = {
    ...readCompilerOptions(ts, repoRoot),
    declaration: true,
    emitDeclarationOnly: true,
    noEmit: false,
    noEmitOnError: false,
    allowJs: true,
    checkJs: false,
    sourceMap: false,
    inlineSourceMap: false,
    declarationMap: false,
    composite: false,
    incremental: false,
    types: [],
    skipLibCheck: true,
    rootDir: repoRoot,
    // TypeScript names its outputs under here; nothing is ever written there.
    outDir: path.join(repoRoot, '.declaration-build-never-written'),
    paths,
  };
  for (const key of ['baseUrl', 'pathsBasePath', 'tsBuildInfoFile', 'declarationDir', 'outFile']) {
    delete options[key];
  }

  const { kept: sources, shadowed } = dedupeByOutput(listSourceFiles(pkg.src));
  for (const { file, by } of shadowed) {
    notes.push(`${relToRepo(file)} has no declaration of its own: ${relToRepo(by)} shadows it`);
  }

  const host = ts.createCompilerHost(options, true);
  const program = ts.createProgram({ rootNames: sources, options, host });
  const formatDiagnostic = diagnostic => {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n').split('\n')[0];
    if (!diagnostic.file) {
      return `TS${diagnostic.code}: ${message}`;
    }
    const { line } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
    return `${relToRepo(diagnostic.file.fileName)}:${line + 1}: TS${diagnostic.code}: ${message}`;
  };
  for (const diagnostic of [
    ...program.getOptionsDiagnostics(),
    ...program.getGlobalDiagnostics(),
  ]) {
    problems.push(formatDiagnostic(diagnostic));
  }

  const emitted = new Map();
  const emitResult = program.emit(
    undefined,
    (fileName, text, _writeByteOrderMark, _onError, sourceFiles) => {
      // .d.json.ts: the declaration of a JSON module, which no declaration needs.
      if (!fileName.endsWith('.d.ts') || !sourceFiles || sourceFiles.length !== 1) {
        return;
      }
      emitted.set(realpath(sourceFiles[0].fileName), text);
    },
    undefined,
    true
  );
  const declarationDiagnostics = new Map();
  for (const diagnostic of emitResult.diagnostics) {
    const file = diagnostic.file ? realpath(diagnostic.file.fileName) : '';
    if (!declarationDiagnostics.has(file)) {
      declarationDiagnostics.set(file, []);
    }
    declarationDiagnostics.get(file).push(diagnostic);
  }

  const resolutionCache = ts.createModuleResolutionCache(
    repoRoot,
    file => (ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase()),
    options
  );
  const resolve = (specifier, containingFile) =>
    ts.resolveModuleName(specifier, containingFile, options, host, resolutionCache).resolvedModule;

  // The specifier under which a consumer reaches `rel` of `target`.
  const packageSpecifier = (target, rel) => {
    if (rel === target.rootRel) {
      return target.name;
    }
    const exportsMap = target.manifest.publishConfig?.exports;
    if (!exportsMap || typeof exportsMap !== 'object') {
      return `${target.name}/${OUT_DIR}/${rel}`;
    }
    for (const entry of target.entries) {
      if (entry.subpath === '.') {
        continue;
      }
      const star = entry.rel.indexOf('*');
      if (star === -1) {
        if (entry.rel === rel) {
          return target.name + entry.subpath.slice(1);
        }
        continue;
      }
      const before = entry.rel.slice(0, star);
      const after = entry.rel.slice(star + 1);
      if (
        rel.startsWith(before) &&
        rel.endsWith(after) &&
        rel.length >= before.length + after.length
      ) {
        const matched = rel.slice(before.length, rel.length - after.length);
        return target.name + entry.subpath.slice(1).replace('*', matched);
      }
    }
    return undefined;
  };

  const mapSpecifier = (specifier, source, owner) => {
    const resolved = resolve(specifier, source);
    if (!resolved) {
      return { error: `'${specifier}' does not resolve`, unresolved: true };
    }
    const file = realpath(resolved.resolvedFileName);
    if (file.endsWith('.json')) {
      return { error: `'${specifier}' is a JSON module` };
    }
    const target = ownerOf(file);
    if (target) {
      const rel = outputRel(target, file);
      if (target === owner) {
        let local = specifier;
        if (!isRelative(specifier)) {
          local = path.posix.relative(path.posix.dirname(outputRel(owner, source)), rel);
          local = local.startsWith('.') ? local : `./${local}`;
        }
        return { specifier: local, ref: { owner: target, rel } };
      }
      const published = packageSpecifier(target, rel);
      if (!published) {
        return {
          error:
            `'${specifier}' leads to ${relToRepo(file)}, which the published exports of ` +
            `${target.name} do not expose`,
        };
      }
      return { specifier: published, ref: { owner: target, rel } };
    }
    // TypeScript remembers a package lookup even when a symlink resolves
    // outside node_modules. Workspace links still need an SDK owner above.
    const linkedDependency =
      resolved.isExternalLibraryImport && !workspaceDirs.some(dir => file.startsWith(dir));
    if (file.split(path.sep).includes('node_modules') || linkedDependency) {
      if (isRelative(specifier) || path.isAbsolute(specifier)) {
        return { error: `'${specifier}' is a path into node_modules` };
      }
      return { specifier, ref: { external: packageNameOf(specifier) } };
    }
    return {
      error: `'${specifier}' leads to ${relToRepo(file)}, which no published SDK package holds`,
    };
  };

  // Rewrites the specifiers of one declaration. Returns its text, what it
  // references, and the specifiers that do not map.
  const rewrite = (text, source, owner) => {
    const dts = ts.createSourceFile(
      `${source}.d.ts`,
      text,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS
    );
    const edits = [];
    const refs = [];
    const errors = [];
    const unresolved = new Set();
    for (const statement of dts.statements) {
      if (
        ts.isImportDeclaration(statement) &&
        !statement.importClause &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        ASSET.test(statement.moduleSpecifier.text)
      ) {
        let end = statement.getEnd();
        if (text[end] === '\n') {
          end += 1;
        }
        edits.push({ start: statement.getStart(dts), end, text: '' });
      }
    }
    const removed = node => edits.some(edit => node.pos >= edit.start && node.end <= edit.end);
    const visit = node => {
      let literal;
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        literal = node.moduleSpecifier;
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      ) {
        literal = node.argument.literal;
      } else if (ts.isExternalModuleReference(node) && ts.isStringLiteral(node.expression)) {
        literal = node.expression;
      } else if (
        ts.isModuleDeclaration(node) &&
        ts.isStringLiteral(node.name) &&
        !node.name.text.includes('*')
      ) {
        literal = node.name;
      }
      if (literal && !removed(literal)) {
        const mapped = mapSpecifier(literal.text, source, owner);
        if (mapped.error) {
          errors.push(mapped.error);
          if (mapped.unresolved) {
            unresolved.add(literal.text);
          }
        } else {
          refs.push(mapped.ref);
          if (mapped.specifier !== literal.text) {
            edits.push({
              start: literal.getStart(dts) + 1,
              end: literal.getEnd() - 1,
              text: mapped.specifier,
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(dts);
    for (const directive of dts.typeReferenceDirectives) {
      errors.push(`/// <reference types="${directive.fileName}" /> needs a global type package`);
    }
    for (const reference of dts.referencedFiles) {
      errors.push(`/// <reference path="${reference.fileName}" /> is not supported`);
    }
    let out = text;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    }
    return { text: out, refs, errors, unresolved };
  };

  // Every declaration of an SDK package in the program: the emitted ones, and
  // the hand-written .d.ts files of src, which are copied.
  const records = new Map();
  for (const [source, text] of emitted) {
    const owner = ownerOf(source);
    if (owner) {
      records.set(keyOf(owner, outputRel(owner, source)), {
        owner,
        source,
        rel: outputRel(owner, source),
        ...rewrite(text, source, owner),
      });
    }
  }
  for (const sourceFile of program.getSourceFiles()) {
    const source = realpath(sourceFile.fileName);
    const owner = ownerOf(source);
    if (owner && source.endsWith('.d.ts')) {
      const rel = outputRel(owner, source);
      if (!records.has(keyOf(owner, rel))) {
        records.set(keyOf(owner, rel), {
          owner,
          source,
          rel,
          ...rewrite(sourceFile.text, source, owner),
        });
      }
    }
  }

  // The imports of a source that did not resolve, styles and assets left out.
  const unresolvedImports = sourceFile =>
    program
      .getSemanticDiagnostics(sourceFile)
      .filter(diagnostic => UNRESOLVED_IMPORT.has(diagnostic.code))
      .map(diagnostic => {
        const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
        return { diagnostic, specifier: /['"]([^'"]+)['"]/.exec(message)?.[1] };
      })
      .filter(({ specifier }) => !(specifier && ASSET.test(specifier)));

  // The public graph: what the types entries reach.
  const ownRels = [...records.values()].filter(r => r.owner === pkg).map(r => r.rel);
  const entryKeys = [];
  for (const entry of pkg.entries) {
    if (!entry.rel.includes('*')) {
      entryKeys.push({ entry, key: keyOf(pkg, entry.rel) });
      continue;
    }
    const [before, after] = entry.rel.split('*');
    const matches = ownRels.filter(rel => rel.startsWith(before) && rel.endsWith(after));
    if (!matches.length) {
      problems.push(`the types of '${entry.subpath}' match no declaration`);
    }
    entryKeys.push(...matches.map(rel => ({ entry, key: keyOf(pkg, rel) })));
  }
  const reached = new Set();
  const walk = (start, onVisit) => {
    const seen = new Set();
    const queue = [start];
    while (queue.length) {
      const key = queue.shift();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      onVisit?.(key);
      for (const ref of records.get(key)?.refs || []) {
        if (ref.owner) {
          queue.push(keyOf(ref.owner, ref.rel));
        }
      }
    }
    return seen;
  };
  for (const { key } of entryKeys) {
    walk(key, visited => reached.add(visited));
  }
  const rootReach = pkg.rootRel ? walk(keyOf(pkg, pkg.rootRel)) : new Set();

  for (const key of [...reached].sort()) {
    const record = records.get(key);
    const [name, rel] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    const owner = packages.find(candidate => candidate.name === name);
    if (!record) {
      const source = findSource(owner.src, rel);
      const why = (source && declarationDiagnostics.get(realpath(source))) || [];
      problems.push(
        `${name}/${OUT_DIR}/${rel}.d.ts is in the public types but was not emitted` +
          (why.length ? `: ${why.map(formatDiagnostic).join('; ')}` : '')
      );
      continue;
    }
    for (const error of record.errors) {
      problems.push(`${relToRepo(record.source)}: ${error}`);
    }
    const sourceFile = program.getSourceFile(record.source);
    if (sourceFile && !record.source.endsWith('.d.ts')) {
      for (const { diagnostic, specifier } of unresolvedImports(sourceFile)) {
        // A specifier that the declaration kept is reported above already.
        if (!record.unresolved?.has(specifier)) {
          problems.push(`${formatDiagnostic(diagnostic)} (an import of the public types)`);
        }
      }
    }
  }
  // Without its root declaration the package reaches nothing, and the problem
  // above says why; the augmentations are checked once the root is emitted.
  const rootEmitted = pkg.rootRel && records.has(keyOf(pkg, pkg.rootRel));
  for (const record of records.values()) {
    if (
      rootEmitted &&
      record.owner === pkg &&
      /\bdeclare\s+global\s*\{/.test(record.text) &&
      /\bnamespace\s+AppTypes\b/.test(record.text) &&
      !rootReach.has(keyOf(pkg, record.rel))
    ) {
      problems.push(
        `${relToRepo(record.source)} augments AppTypes, but the root types do not reach it: ` +
          `re-export it from the types entry (export type * from '...')`
      );
    }
  }

  const files = new Map();
  for (const record of records.values()) {
    if (record.owner !== pkg) {
      continue;
    }
    if (record.errors.length) {
      if (!reached.has(keyOf(pkg, record.rel))) {
        notes.push(
          `${relToRepo(record.source)} is left out (not in the public types): ${record.errors.join('; ')}`
        );
      }
      continue;
    }
    files.set(`${record.rel}.d.ts`, record.text);
  }
  for (const source of sources) {
    const rel = outputRel(pkg, source);
    if (!records.has(keyOf(pkg, rel)) && !reached.has(keyOf(pkg, rel))) {
      const why = declarationDiagnostics.get(source) || [];
      notes.push(
        `${relToRepo(source)} has no declaration (not in the public types)` +
          (why.length ? `: ${why.map(formatDiagnostic).join('; ')}` : '')
      );
    }
  }

  const otherPackages = [
    ...new Set(
      [...reached].map(key => key.slice(0, key.indexOf(':'))).filter(name => name !== pkg.name)
    ),
  ].sort();
  return {
    name: pkg.name,
    files,
    problems,
    notes,
    stats: {
      sources: sources.length,
      emitted: files.size,
      publicGraph: [...reached].filter(key => key.startsWith(`${pkg.name}:`)).length,
      otherPackages,
    },
  };
}

/**
 * Replaces `<packageDir>/dist/types` with `files`, or removes it when `files`
 * is null (a failed build leaves no declarations to pack).
 */
export function writeDeclarations(packageDir, files) {
  const outDir = path.resolve(packageDir, OUT_DIR);
  fs.rmSync(outDir, { recursive: true, force: true });
  if (!files) {
    return;
  }
  for (const [rel, text] of files) {
    const file = path.resolve(outDir, rel);
    if (!file.startsWith(outDir + path.sep)) {
      throw new Error(`Refusing to write ${file}, outside ${outDir}`);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { verbose: { type: 'boolean' } },
  });
  const packageDir = path.resolve(positionals[0] || process.cwd());
  const verbose = Boolean(values.verbose);
  const started = Date.now();
  const ts = loadTypeScript(scriptRepoRoot);
  const result = buildDeclarations({
    repoRoot: scriptRepoRoot,
    packageDir,
    ts,
    sdkPackages: loadSdkPackages(scriptRepoRoot),
  });
  if (verbose) {
    for (const note of result.notes) {
      console.log(`  note: ${note}`);
    }
  }
  if (result.problems.length) {
    writeDeclarations(packageDir, null);
    console.error(
      `${result.name}: the declarations cannot be published (${result.problems.length} problem(s)):`
    );
    for (const problem of result.problems) {
      console.error(`  - ${problem}`);
    }
    process.exit(1);
  }
  writeDeclarations(packageDir, result.files);
  const { emitted, publicGraph, otherPackages } = result.stats;
  console.log(
    `${result.name}: wrote ${emitted} declaration files to ${OUT_DIR} in ` +
      `${((Date.now() - started) / 1000).toFixed(1)} s; the public types are ${publicGraph} of them` +
      (otherPackages.length ? `, and use ${otherPackages.join(', ')}` : '') +
      (result.notes.length && !verbose
        ? ` (${result.notes.length} note(s): --verbose lists them)`
        : '')
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`build-declarations: ${error.message}`);
    process.exit(1);
  }
}
