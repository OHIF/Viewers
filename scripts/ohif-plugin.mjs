#!/usr/bin/env node
// scripts/ohif-plugin.mjs
//
// Dependency-free helper for managing platform/app/pluginConfig.json.
// Replaces the platform/cli config-mutation flows (add/remove/link/unlink)
// and adds `doctor` (config health checks) and `list`.
//
// Uses node: built-ins only. The one non-built-in it touches at runtime is
// the real `semver` package (resolved from platform/app's resolution paths,
// never a dependency of this script) so the doctor's range verdicts are
// bit-identical to the runtime loader's semver check.
//
// Invariant: the config file is only ever written by an explicit subcommand
// (add/remove/link/unlink). list and doctor are strictly read-only.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_PATH = path.join(REPO_ROOT, 'platform', 'app', 'pluginConfig.json');
export const SCHEMA_PATH = path.join(REPO_ROOT, 'platform', 'app', 'pluginConfig.schema.json');
const APP_SRC_DIR = path.join(REPO_ROOT, 'platform', 'app', 'src');
const WRITE_PLUGIN_IMPORTS = path.join(
  REPO_ROOT,
  'platform',
  'app',
  '.rspack',
  'writePluginImportsFile.js'
);

// The package a specifier names: '@scope/name' or 'name' ('react/jsx-runtime'
// -> 'react').
export const packageOf = spec =>
  spec
    .split('/')
    .slice(0, spec.startsWith('@') ? 2 : 1)
    .join('/');

// The specifiers the host's dedupe aliases (.rspack/resolveConfig.js) send to
// its own copy, from any importer: bare package names, plus react/jsx-runtime.
export const DEDUPED_SPECIFIERS = Object.keys(
  createRequire(import.meta.url)(path.join(REPO_ROOT, '.rspack', 'resolveConfig.js')).dedupeAlias
).map(key => key.replace(/\$$/, ''));

// Packages the host owns as singletons: the packages of those aliases. A copy
// in a directory-linked plugin's own node_modules (React for the template's
// tests, the host's packages for typed APIs) is fine for bare imports; only a
// subpath import (e.g. react-dom/client) reaches it, which doctor reports.
export const HOST_SINGLETON_PACKAGES = [...new Set(DEDUPED_SPECIFIERS.map(packageOf))];

// Runtime imports in a plugin's src/: { file, line, spec }. Declaration files
// and type-only imports are skipped; the compiler erases them before bundling.
const IMPORT_RE =
  /\b(?:(import|export)(\s+type\b)?([\w$*\s{},]*?)\bfrom\s*|import\s*\(\s*|import\s+|require\s*\(\s*)['"]([^'"\n]+)['"]/g;
export function runtimeImports(srcDir) {
  const found = [];
  const walk = dir => {
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        if (dirent.name !== 'node_modules') walk(full);
        continue;
      }
      if (!/\.[cm]?[jt]sx?$/.test(dirent.name) || /\.d\.[cm]?ts$/.test(dirent.name)) continue;
      const text = fs.readFileSync(full, 'utf8');
      for (const match of text.matchAll(IMPORT_RE)) {
        const [, , typeKeyword, clause = '', spec] = match;
        const lineStart = text.lastIndexOf('\n', match.index) + 1;
        if (/^\s*(\/\/|\/\*|\*)/.test(text.slice(lineStart, match.index))) continue;
        const named = /^\s*\{([^}]*)\}\s*$/.exec(clause);
        const allTypes =
          named &&
          named[1].split(',').some(part => part.trim()) &&
          named[1].split(',').every(part => !part.trim() || /^type\s/.test(part.trim()));
        if (typeKeyword || allTypes) continue;
        found.push({
          file: path.relative(path.dirname(srcDir), full).split(path.sep).join('/'),
          line: text.slice(0, match.index).split('\n').length,
          spec,
        });
      }
    }
  };
  if (fs.existsSync(srcDir)) walk(srcDir);
  return found;
}

export const readConfig = (configPath = CONFIG_PATH) =>
  JSON.parse(fs.readFileSync(configPath, 'utf8'));
// 2-space indent + trailing newline: reproduces the established formatting of
// the file (and of the CLI this replaces) so mutations produce minimal diffs.
export const serializeConfig = c => JSON.stringify(c, null, 2) + '\n';
export const writeConfig = (c, configPath = CONFIG_PATH) =>
  fs.writeFileSync(configPath, serializeConfig(c));

// 'pkg@range' -> { name, range } ; survives scopes ('@scope/pkg@^1.0.0').
export function splitSpec(spec) {
  const at = spec.lastIndexOf('@');
  if (at > 0) {
    return { name: spec.slice(0, at), range: spec.slice(at + 1) };
  }
  return { name: spec, range: undefined };
}

// The npm-name grammar, read from the same schema the build validates
// pluginConfig.json against rather than retyped here (see
// platform/app/src/__tests__/pluginConfigSchemaParity.test.js).
export const PACKAGE_NAME_PATTERN = new RegExp(
  JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8')).definitions.plugin.properties.packageName.pattern
);

// cmd.exe metacharacters lose their special meaning inside double quotes —
// except `"` itself and `%` (variable expansion). No legitimate package spec
// needs either, nor a newline.
const CMD_UNQUOTABLE = /["%\r\n]/;

// Gate for anything that reaches an argv we hand to pnpm. The package name is
// held to the npm grammar (it is also what lands in pluginConfig.json); the
// range is only checked for characters that survive quoting, so ordinary
// ranges ('^1.0.0', '>=1 <2', 'file:../x') pass untouched.
export function assertSafeSpec(spec) {
  const { name, range } = splitSpec(spec);
  if (!PACKAGE_NAME_PATTERN.test(name)) {
    die(
      2,
      `"${name}" is not a valid npm package name (${PACKAGE_NAME_PATTERN.source}) — ` +
        'refusing to pass it to pnpm'
    );
  }
  if (CMD_UNQUOTABLE.test(spec)) {
    die(2, `"${spec}" contains a quote, percent sign, or newline — refusing to pass it to a shell`);
  }
  return { name, range };
}

// Section detection: the CLI's keyword convention. In-tree modes carry
// 'ohif-mode' but in-tree extensions have no keywords, so when keywords are
// absent the caller must pass --extension or --mode.
export function sectionFromKeywords(keywords) {
  if (Array.isArray(keywords)) {
    if (keywords.includes('ohif-mode')) return 'modes';
    if (keywords.includes('ohif-extension')) return 'extensions';
  }
  return undefined;
}

function sectionFromFlags(args) {
  const wantsExtension = args.includes('--extension');
  const wantsMode = args.includes('--mode');
  if (wantsExtension && wantsMode) {
    die(2, 'pass only one of --extension or --mode');
  }
  if (wantsExtension) return 'extensions';
  if (wantsMode) return 'modes';
  return undefined;
}

function requireSection(pkgName, keywords, flagSection) {
  const section = flagSection || sectionFromKeywords(keywords);
  if (!section) {
    die(
      2,
      `${pkgName}: cannot determine section from package keywords — pass --extension or --mode`
    );
  }
  return section;
}

// Mirrors the build's directory grammar (writePluginImportsFile.js):
// './x' -> repo root, '~/x' -> home dir, anything else is used verbatim.
export function fromDirectory(dirPath) {
  if (!dirPath) return undefined;
  if (dirPath[0] === '.') return path.join(APP_SRC_DIR, '../../..') + dirPath.substring(1);
  if (dirPath[0] === '~') return os.homedir() + dirPath.substring(1);
  return dirPath;
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

// In-tree workspace scan: package name -> 'extensions/<dir>' | 'modes/<dir>'.
export function getWorkspacePluginDirs() {
  const map = {};
  for (const group of ['extensions', 'modes']) {
    const root = path.join(REPO_ROOT, group);
    if (!fs.existsSync(root)) continue;
    for (const dir of fs.readdirSync(root)) {
      const pkg = readJsonSafe(path.join(root, dir, 'package.json'));
      if (pkg && pkg.name) {
        map[pkg.name] = `${group}/${dir}`;
      }
    }
  }
  return map;
}

// Source classification per entry, mirroring the build's resolution order:
// (1) entry.directory, (2) in-tree workspace, (3) root node_modules, else MISSING.
export function classifySource(entry, workspaceDirs = getWorkspacePluginDirs()) {
  const name = entry.packageName;
  if (entry.directory) {
    const abs = fromDirectory(entry.directory);
    const ok = abs && fs.existsSync(path.join(abs, 'package.json'));
    return { kind: 'directory', label: `directory: ${entry.directory}`, dir: ok ? abs : undefined };
  }
  const workspaceRel = name && workspaceDirs[name];
  if (workspaceRel) {
    return {
      kind: 'workspace',
      label: `workspace: ${workspaceRel}`,
      dir: path.join(REPO_ROOT, workspaceRel),
    };
  }
  const nm = name && path.join(REPO_ROOT, 'node_modules', name);
  if (nm && fs.existsSync(path.join(nm, 'package.json'))) {
    return { kind: 'node_modules', label: 'node_modules', dir: nm };
  }
  return { kind: 'missing', label: 'MISSING', dir: undefined };
}

// Stored `directory` values always use forward slashes so they round-trip
// through the build's fromDirectory grammar on every platform.
export function directoryValueFor(absPath) {
  const abs = path.resolve(absPath);
  const rel = path.relative(REPO_ROOT, abs);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return './' + rel.split(path.sep).join('/');
  }
  return abs.split(path.sep).join('/');
}

function runPnpm(args) {
  // Invocation shape matters on Windows. `execFileSync('pnpm', …)` needs a shell
  // there (Node has refused to spawn .cmd/.bat shims without one since
  // 18.20/20.12, CVE-2024-27980), and a shell then re-parses the joined argv:
  // `^` — cmd's escape character and an extremely common semver range prefix —
  // is silently eaten, so `pkg@^1.0.0` reaches pnpm as `pkg@1.0.0`, and `&`,
  // `|`, `<`, `>` would be honored as operators rather than passed through.
  //
  // Fast path: under a pnpm script (`pnpm plugin …`, the documented entry point)
  // npm_execpath points at pnpm's own JS entry. Run it with the current node
  // binary and NO shell — argv is passed through verbatim, nothing to escape.
  const execpath = process.env.npm_execpath;
  if (execpath && /\.[cm]?js$/.test(execpath) && fs.existsSync(execpath)) {
    execFileSync(process.execPath, [execpath, ...args], { cwd: REPO_ROOT, stdio: 'inherit' });
    return;
  }
  if (process.platform !== 'win32') {
    execFileSync('pnpm', args, { cwd: REPO_ROOT, stdio: 'inherit' });
    return;
  }
  // Standalone `node scripts/ohif-plugin.mjs …` on win32: cmd.exe is
  // unavoidable, so quote every argument to keep metacharacters literal.
  // Callers pass argv through assertSafeSpec first, so no argument can contain
  // a `"`, `%`, or newline — the three things quoting cannot neutralize.
  execFileSync(
    'pnpm',
    args.map(arg => `"${arg}"`),
    { cwd: REPO_ROOT, stdio: 'inherit', shell: true }
  );
}

const defaultCtx = () => ({
  configPath: CONFIG_PATH,
  rootPkgPath: path.join(REPO_ROOT, 'package.json'),
  appPkgPath: path.join(REPO_ROOT, 'platform', 'app', 'package.json'),
  nodeModulesDir: path.join(REPO_ROOT, 'node_modules'),
  runPnpm,
});

function isRootDependency(name, rootPkgPath) {
  const rootPkg = readJsonSafe(rootPkgPath) || {};
  return Boolean(
    (rootPkg.dependencies && rootPkg.dependencies[name]) ||
      (rootPkg.devDependencies && rootPkg.devDependencies[name])
  );
}

function die(code, message) {
  console.error(message);
  process.exit(code);
}

// ---------------------------------------------------------------------------
// Subcommands
// ---------------------------------------------------------------------------

// Install `spec` to the root workspace (where the build's node_modules
// fallback resolves from) unless `name` is already a root dependency.
function installToRoot(name, spec, ctx) {
  if (isRootDependency(name, ctx.rootPkgPath)) {
    console.log(`${name} is already a root dependency — skipping pnpm add`);
    return;
  }
  try {
    ctx.runPnpm(['add', '-w', spec]);
  } catch (e) {
    process.exit(typeof e.status === 'number' ? e.status : 1);
  }
}

const isDeclared = (config, name) =>
  ['extensions', 'modes'].some(section =>
    (config[section] || []).some(entry => entry && entry.packageName === name)
  );

// A peer the package marks optional in peerDependenciesMeta: never added for
// it, and doctor doesn't report it.
const isOptionalPeer = (pkg, name) =>
  ((pkg.peerDependenciesMeta || {})[name] || {}).optional === true;

// Declare `name` in `section`; true when the config changed.
function declare(config, section, name, configPath, reason = '') {
  const list = config[section] || (config[section] = []);
  if (list.some(entry => entry && entry.packageName === name)) {
    console.log(`${name} is already declared in "${section}" — leaving the entry untouched`);
    return false;
  }
  list.push({ packageName: name });
  console.log(`added { "packageName": "${name}" } to "${section}" in ${configPath}${reason}`);
  return true;
}

// The old CLI's add-mode also installed and declared the OHIF plugins a mode
// lists as peers. Do the same for the peers pnpm has installed: a peer counts
// as a plugin when its package carries the ohif-extension or ohif-mode keyword
// (an uninstalled peer can't be told apart from a library; doctor warns about
// those). Each one also becomes a root dependency, so a later install or
// removal can't take it away while it is still declared. In-tree plugins are
// left to their own entries, and optional peers are skipped. A peer added here
// gets the same treatment for its own peers; each is declared before its peers
// are visited, so the isDeclared check also stops a cycle.
// Finding the peer at <root>/node_modules/<peer> relies on two root settings:
// pnpm's default auto-install-peers, and nodeLinker: hoisted (an isolated
// layout keeps a peer-only install under .pnpm/). If either changes, peers are
// skipped here and doctor's "isn't installed" warning takes over.
export function addPluginPeers(pkg, config, ctx, workspaceDirs = getWorkspacePluginDirs()) {
  let changed = false;
  for (const [peerName, range] of Object.entries(pkg.peerDependencies || {})) {
    if (isDeclared(config, peerName) || workspaceDirs[peerName]) continue;
    if (isOptionalPeer(pkg, peerName)) continue;
    const peerPkgPath = path.join(ctx.nodeModulesDir, peerName, 'package.json');
    const peerPkg = readJsonSafe(peerPkgPath);
    const section = peerPkg && sectionFromKeywords(peerPkg.keywords);
    if (!section) continue;
    const peerSpec = `${peerName}@${range}`;
    assertSafeSpec(peerSpec);
    installToRoot(peerName, peerSpec, ctx);
    changed = declare(config, section, peerName, ctx.configPath, ` (a peer of ${pkg.name})`) || changed;
    changed = addPluginPeers(readJsonSafe(peerPkgPath) || peerPkg, config, ctx, workspaceDirs) || changed;
  }
  return changed;
}

export function cmdAdd(args, ctx = defaultCtx()) {
  const spec = args.find(a => !a.startsWith('--'));
  if (!spec) die(2, 'usage: plugin add <pkg>[@range] [--extension|--mode] [--no-peers]');
  const flagSection = sectionFromFlags(args);
  // Validate before anything reaches pnpm's argv (see assertSafeSpec/runPnpm).
  const { name } = assertSafeSpec(spec);

  installToRoot(name, spec, ctx);

  const pkg = readJsonSafe(path.join(ctx.nodeModulesDir, name, 'package.json'));
  if (!pkg) {
    die(1, `${name}: not found in node_modules after install — cannot determine section`);
  }
  const section = requireSection(name, pkg.keywords, flagSection);

  const config = readConfig(ctx.configPath);
  let changed = declare(config, section, name, ctx.configPath);
  if (!args.includes('--no-peers')) {
    changed = addPluginPeers(pkg, config, ctx) || changed;
  }
  if (changed) {
    writeConfig(config, ctx.configPath);
  }
  return cmdDoctor([], ctx);
}

export function cmdRemove(args, ctx = defaultCtx()) {
  const arg = args.find(a => !a.startsWith('--'));
  if (!arg) die(2, 'usage: plugin remove <pkg>');
  // `remove` takes a bare name (no @range), and it too reaches pnpm's argv.
  const { name } = assertSafeSpec(arg);

  const config = readConfig(ctx.configPath);
  let removed = false;
  for (const section of ['extensions', 'modes']) {
    const list = config[section] || [];
    const i = list.findIndex(entry => entry && entry.packageName === name);
    if (i !== -1) {
      list.splice(i, 1);
      removed = true;
      console.log(`removed ${name} from "${section}"`);
      break;
    }
  }
  if (!removed) {
    die(1, `${name} is not declared in pluginConfig.json`);
  }
  writeConfig(config, ctx.configPath);

  if (isRootDependency(name, ctx.rootPkgPath)) {
    try {
      ctx.runPnpm(['remove', '-w', name]);
    } catch (e) {
      process.exit(typeof e.status === 'number' ? e.status : 1);
    }
  } else {
    console.log('no root dependency to remove (workspace or directory-linked package)');
  }
  return cmdDoctor([], ctx);
}

export function cmdList(args, ctx = defaultCtx()) {
  const config = readConfig(ctx.configPath);
  const workspaceDirs = getWorkspacePluginDirs();
  const rows = [];
  for (const section of ['extensions', 'modes']) {
    for (const entry of config[section] || []) {
      rows.push({
        section,
        name: entry.packageName || JSON.stringify(entry),
        enabled: entry.default !== false ? 'enabled' : 'disabled',
        source: classifySource(entry, workspaceDirs).label,
      });
    }
  }
  const nameW = Math.max(...rows.map(r => r.name.length), 4);
  const enW = 'disabled'.length;
  for (const section of ['extensions', 'modes']) {
    console.log(`${section}:`);
    for (const r of rows.filter(r => r.section === section)) {
      console.log(`  ${r.name.padEnd(nameW)}  ${r.enabled.padEnd(enW)}  ${r.source}`);
    }
  }
  if ((config.public || []).length) {
    console.log('public:');
    for (const entry of config.public) {
      const label = entry.packageName || entry.directory;
      const details = [
        entry.packageName && entry.directory ? `directory: ${entry.directory}` : undefined,
        entry.to ? `to: ${entry.to}` : undefined,
      ]
        .filter(Boolean)
        .join('  ');
      console.log(`  ${label}${details ? '  ' + details : ''}`);
    }
  }
  return 0;
}

export function cmdLink(args, ctx = defaultCtx()) {
  const rawPath = args.find(a => !a.startsWith('--'));
  if (!rawPath) die(2, 'usage: plugin link <path> [--extension|--mode]');
  const flagSection = sectionFromFlags(args);
  const abs = path.resolve(process.cwd(), rawPath);
  const pkg = readJsonSafe(path.join(abs, 'package.json'));
  if (!pkg || !pkg.name) {
    die(1, `${abs}: no readable package.json with a "name" field`);
  }
  const section = requireSection(pkg.name, pkg.keywords, flagSection);
  const directory = directoryValueFor(abs);

  const config = readConfig(ctx.configPath);
  const list = config[section] || (config[section] = []);
  const existing = list.find(entry => entry && entry.packageName === pkg.name);
  if (existing) {
    existing.directory = directory; // upsert in place; preserves the default flag
  } else {
    list.push({ packageName: pkg.name, directory });
  }
  writeConfig(config, ctx.configPath);
  console.log(
    `linked in "${section}": ` +
      JSON.stringify(existing || { packageName: pkg.name, directory })
  );
  return cmdDoctor([], ctx);
}

export function cmdUnlink(args, ctx = defaultCtx()) {
  const arg = args.find(a => !a.startsWith('--'));
  if (!arg) die(2, 'usage: plugin unlink <name-or-path>');
  let name = arg;
  if (arg.includes('/') || arg.includes(path.sep)) {
    const pkg = readJsonSafe(path.resolve(process.cwd(), arg, 'package.json'));
    if (pkg && pkg.name) {
      name = pkg.name;
    }
  }
  const config = readConfig(ctx.configPath);
  for (const section of ['extensions', 'modes']) {
    const list = config[section] || [];
    const i = list.findIndex(entry => entry && entry.packageName === name);
    if (i === -1) continue;
    if (!list[i].directory) {
      die(1, `${name} is declared but not directory-linked — use: pnpm plugin remove ${name}`);
    }
    list.splice(i, 1);
    writeConfig(config, ctx.configPath);
    console.log(`unlinked ${name} (entry removed from "${section}")`);
    return 0;
  }
  die(1, `${name} is not declared in pluginConfig.json`);
}

// ---------------------------------------------------------------------------
// doctor
// ---------------------------------------------------------------------------

export function cmdDoctor(args, ctx = defaultCtx()) {
  let failed = false;
  const ok = msg => console.log(`[ok]   ${msg}`);
  const warn = msg => console.log(`[warn] ${msg}`);
  const skip = msg => console.log(`[skip] ${msg}`);
  const fail = msg => {
    failed = true;
    console.log(`[FAIL] ${msg}`);
  };

  // (a) parse
  let config;
  try {
    config = readConfig(ctx.configPath);
    ok(`parse: ${path.relative(REPO_ROOT, ctx.configPath)} is valid JSON`);
  } catch (e) {
    fail(`parse: ${e.message}`);
    return 1;
  }

  // (b) schema — single source of truth: reuse the build's validator.
  const cjsRequire = createRequire(import.meta.url);
  try {
    const { validatePluginConfig } = cjsRequire(WRITE_PLUGIN_IMPORTS);
    const errors = validatePluginConfig(config);
    if (errors.length) {
      errors.forEach(e => fail(`schema: ${e}`));
    } else {
      ok('schema: matches pluginConfig.schema.json (build validator)');
    }
  } catch (e) {
    fail(`schema: ${e.message}`);
  }

  // (c) resolution
  const workspaceDirs = getWorkspacePluginDirs();
  const resolved = []; // { entry, section, source }
  let unresolvable = 0;
  for (const section of ['extensions', 'modes']) {
    for (const entry of config[section] || []) {
      const source = classifySource(entry, workspaceDirs);
      if (source.kind === 'missing' || !source.dir) {
        unresolvable++;
        const hint = entry.directory
          ? `fix or remove the "directory" value (${entry.directory})`
          : `pnpm add -w ${entry.packageName}`;
        fail(`resolution: ${entry.packageName} is unresolvable — ${hint}`);
      } else {
        resolved.push({ entry, section, source });
      }
    }
  }
  if (!unresolvable) {
    ok(`resolution: all ${resolved.length} declared plugins resolve to a package.json`);
  }

  // (d) @ohif/core peer range against the host version.
  // Host version source is version.txt (what the build stamps into
  // process.env.VERSION_NUMBER and what the runtime loader checks), NOT
  // platform/core/package.json — warn when the two disagree.
  let hostVersion;
  try {
    hostVersion = fs.readFileSync(path.join(REPO_ROOT, 'version.txt'), 'utf8').trim();
  } catch (e) {
    fail(`host version: cannot read version.txt — ${e.message}`);
  }
  const corePkg = readJsonSafe(path.join(REPO_ROOT, 'platform', 'core', 'package.json'));
  if (hostVersion && corePkg && corePkg.version && corePkg.version !== hostVersion) {
    warn(
      `host version skew: version.txt has ${hostVersion} but platform/core/package.json has ` +
        `${corePkg.version} — the runtime loader checks version.txt`
    );
  }
  let semver;
  try {
    semver = createRequire(path.join(REPO_ROOT, 'platform', 'app', 'package.json'))('semver');
  } catch {
    semver = undefined;
  }
  if (!hostVersion) {
    // already failed above
  } else if (!semver) {
    skip('@ohif/core range checks: semver not resolvable from platform/app — run pnpm install');
  } else {
    for (const { entry, source } of resolved) {
      const pkg = readJsonSafe(path.join(source.dir, 'package.json'));
      if (!pkg) continue;
      const range =
        (pkg.peerDependencies && pkg.peerDependencies['@ohif/core']) ||
        (pkg.dependencies && pkg.dependencies['@ohif/core']);
      if (!range) {
        warn(`${entry.packageName} does not declare @ohif/core in peerDependencies`);
      } else if (range.startsWith('workspace:')) {
        // In-tree link; semver.satisfies() cannot evaluate workspace: ranges.
        ok(`${entry.packageName} @ohif/core "${range}" (workspace link)`);
      } else if (semver.satisfies(hostVersion, range, { includePrerelease: true })) {
        ok(`${entry.packageName} @ohif/core "${range}" satisfied by host ${hostVersion}`);
      } else {
        fail(`host @ohif/core ${hostVersion} does not satisfy "${range}" (${entry.packageName})`);
      }
    }
  }

  // (d2) host-singleton packages in a directory-linked plugin. Its own copies
  // (devDependencies for tests and types) are fine: the dedupe aliases send
  // its bare imports to the host's copy. A subpath import (e.g.
  // react-dom/client) is not aliased and loads the plugin's copy, so name each
  // one that reaches a local copy. A host package in `dependencies` would also
  // be installed for everyone who installs the plugin.
  for (const { entry, source } of resolved) {
    if (source.kind !== 'directory') continue;
    const pkg = readJsonSafe(path.join(source.dir, 'package.json')) || {};
    const inDependencies = HOST_SINGLETON_PACKAGES.filter(name => (pkg.dependencies || {})[name]);
    if (inDependencies.length) {
      warn(
        `${entry.packageName} lists ${inDependencies.join(', ')} in dependencies — host ` +
          `packages belong in peerDependencies (and in devDependencies when tests or types ` +
          `need them)`
      );
    }
    const locals = HOST_SINGLETON_PACKAGES.filter(name =>
      fs.existsSync(path.join(source.dir, 'node_modules', name))
    );
    if (!locals.length) continue;
    const reaching = runtimeImports(path.join(source.dir, 'src')).filter(
      ({ spec }) => !DEDUPED_SPECIFIERS.includes(spec) && locals.includes(packageOf(spec))
    );
    for (const { file, line, spec } of reaching) {
      warn(
        `${entry.packageName}: ${file}:${line} imports "${spec}", which loads the plugin's own ` +
          `${packageOf(spec)}, not the host's: only the bare "${packageOf(spec)}" resolves to ` +
          `the host's copy`
      );
    }
    if (!reaching.length) {
      ok(
        `${entry.packageName}: no runtime import in src/ reaches its own ${locals.join(', ')}; ` +
          `bare imports resolve to the host's copies`
      );
    }
  }

  const declared = new Set(
    [...(config.extensions || []), ...(config.modes || [])]
      .map(entry => entry && entry.packageName)
      .filter(Boolean)
  );

  // (d3) dangling references after `plugin remove` — a declared mode
  // peer-requiring a plugin that is no longer declared (or no longer
  // resolvable at all) only breaks later, at build/mode-registration time.
  // A peer counts as a plugin when it resolves to a package carrying an
  // ohif-extension/ohif-mode keyword, lives in the in-tree extensions/ or
  // modes/ workspaces, or follows the @ohif/extension-*|@ohif/mode-* naming
  // convention (the only signal left when the package was fully uninstalled).
  for (const { entry, source } of resolved) {
    const pkg = readJsonSafe(path.join(source.dir, 'package.json'));
    if (!pkg) continue;
    for (const peerName of Object.keys(pkg.peerDependencies || {})) {
      if (peerName === entry.packageName || declared.has(peerName)) continue;
      if (isOptionalPeer(pkg, peerName)) continue;
      const peerSource = classifySource({ packageName: peerName }, workspaceDirs);
      const peerPkg = peerSource.dir
        ? readJsonSafe(path.join(peerSource.dir, 'package.json'))
        : undefined;
      const isPlugin =
        (peerPkg && sectionFromKeywords(peerPkg.keywords)) ||
        workspaceDirs[peerName] ||
        /^@ohif\/(extension|mode)-/.test(peerName);
      if (!isPlugin) {
        // A peer that isn't installed at all can't be told apart from a
        // library by its keywords. Third-party extensions are rarely named
        // @ohif/extension-*, so say so rather than staying silent.
        if (!peerSource.dir) {
          warn(
            `${entry.packageName} peer-requires ${peerName}, which isn't installed — if it is ` +
              `an OHIF extension or mode, add it (pnpm plugin add ${peerName})`
          );
        }
        continue; // library peer (react, @ohif/core, ...)
      }
      const detail = peerSource.dir
        ? 'installed but not declared in pluginConfig.json'
        : 'neither declared nor resolvable';
      fail(
        `dangling reference: ${entry.packageName} peer-requires ${peerName}, which is ` +
          `${detail} — re-add it (pnpm plugin add ${peerName}) or remove ${entry.packageName}`
      );
    }
  }

  // (e) installed-but-undeclared keyword report (never writes the config).
  // node_modules is hoisted, so it holds every package installed anywhere in
  // the workspace. One the root or app package.json lists was installed for the
  // viewer; any other may be only a library some package imports, so the
  // warning says how it got there rather than telling the user to declare it.
  const listedForViewer = new Set(
    [ctx.rootPkgPath, ctx.appPkgPath].flatMap(file => {
      const pkg = readJsonSafe(file) || {};
      return [...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {})];
    })
  );
  const dependentPlugins = {}; // package name -> declared plugins listing it in dependencies
  for (const { entry, source } of resolved) {
    const pkg = readJsonSafe(path.join(source.dir, 'package.json'));
    if (!pkg) continue;
    for (const name of Object.keys(pkg.dependencies || {})) {
      (dependentPlugins[name] ||= []).push(entry.packageName);
    }
  }
  const reportUndeclared = (name, keyword) => {
    const target = keyword === 'ohif-mode' ? 'modes' : 'extensions';
    const addIt =
      `add to "${target}" in platform/app/pluginConfig.json:\n        { "packageName": "${name}" }`;
    if (listedForViewer.has(name)) {
      warn(`${name} (keyword ${keyword}) is installed but not declared — ${addIt}`);
    } else if (dependentPlugins[name]) {
      const plugins = dependentPlugins[name].join(' and ');
      warn(
        `${name} (keyword ${keyword}) is installed as a dependency of ${plugins} but not ` +
          `declared — ignore this if it is only imported as a library; if it must be ` +
          `registered for ${plugins} to work, ${addIt}`
      );
    } else {
      warn(
        `${name} (keyword ${keyword}) is installed as an indirect dependency but not ` +
          `declared — ignore this if it is only imported as a library; if a plugin needs ` +
          `it registered, ${addIt}`
      );
    }
  };
  const scanPackageDir = pkgDir => {
    const pkg = readJsonSafe(path.join(pkgDir, 'package.json'));
    // In-tree plugins are linked into node_modules too; the in-tree check below
    // reports them.
    if (!pkg || !pkg.name || declared.has(pkg.name) || workspaceDirs[pkg.name]) return;
    const keyword = Array.isArray(pkg.keywords)
      ? pkg.keywords.find(k => k === 'ohif-extension' || k === 'ohif-mode')
      : undefined;
    if (keyword) {
      reportUndeclared(pkg.name, keyword);
    }
  };
  if (fs.existsSync(ctx.nodeModulesDir)) {
    for (const name of fs.readdirSync(ctx.nodeModulesDir)) {
      if (name.startsWith('.')) continue;
      const full = path.join(ctx.nodeModulesDir, name);
      if (name.startsWith('@')) {
        let scoped = [];
        try {
          scoped = fs.readdirSync(full);
        } catch {
          // unreadable scope dir; ignore
        }
        for (const sub of scoped) {
          scanPackageDir(path.join(full, sub));
        }
      } else {
        scanPackageDir(full);
      }
    }
  }
  // In-tree workspaces are only discovered through explicit entries, so an
  // undeclared extensions/* or modes/* checkout silently never loads.
  for (const [name, rel] of Object.entries(workspaceDirs)) {
    if (declared.has(name)) continue;
    const target = rel.startsWith('modes/') ? 'modes' : 'extensions';
    warn(
      `${name} (in-tree ${rel}) is not declared — add to "${target}" in ` +
        `platform/app/pluginConfig.json:\n        { "packageName": "${name}" }`
    );
  }

  return failed ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const USAGE = `usage: node scripts/ohif-plugin.mjs <subcommand>

subcommands:
  add <pkg>[@range] [--extension|--mode] [--no-peers]
                                           install to the root workspace (pnpm add -w)
                                           when absent, declare it in pluginConfig.json,
                                           also install and declare the OHIF plugins it
                                           lists as peers (unless --no-peers), then run
                                           doctor
  remove <pkg>                             remove the declaration; pnpm remove -w when it
                                           is a root dependency; then run doctor
  list                                     print declared extensions/modes with source
  link <path> [--extension|--mode]         declare an out-of-tree checkout via "directory"
  unlink <name-or-path>                    remove a directory-linked declaration
  doctor                                   config health checks (exit 1 on any FAIL)
`;

export function main(argv = process.argv.slice(2)) {
  const [subcommand, ...rest] = argv;
  const commands = {
    add: cmdAdd,
    remove: cmdRemove,
    list: cmdList,
    link: cmdLink,
    unlink: cmdUnlink,
    doctor: cmdDoctor,
  };
  const command = commands[subcommand];
  if (!command) {
    console.error(USAGE);
    process.exit(2);
  }
  process.exit(command(rest) || 0);
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main();
}
