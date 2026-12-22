#!/usr/bin/env node
// create-ohif: scaffolds OHIF workspaces, extensions, modes, and deployment configs.
//
// Single-file ESM bin. Imports only node builtins plus @clack/prompts, which is
// loaded lazily and ONLY for the interactive prompt flow, so fully-flagged
// (non-interactive) invocations work even before dependencies are installed.
//
// Template trees live in ../templates/<template>/. Dotfiles cannot ship inside
// an npm tarball (npm pack always excludes .npmrc and consumes nested
// .gitignore files as ignore-rule sources), so templates store them with a
// single leading underscore (_npmrc, _gitignore, _rspack/) and the rename pass
// below restores the dot. Double-underscore names (src/__tests__) are left
// untouched.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const selfPkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

// The OHIF version create-ohif targets: the peer ranges, coreVersionRange and a
// workspace's pinned ohifVersion come from it. Run from a checkout's
// platform/create-ohif (the documented in-tree command), it is the checkout's
// version: only a release bumps this package's own version, so between releases
// it trails the repo's. The published package never runs from a checkout.
const selfVersion = checkoutVersion() ?? selfPkg.version;

function checkoutVersion() {
  const packageDir = fileURLToPath(new URL('..', import.meta.url));
  const root = path.resolve(packageDir, '..', '..');
  const isCheckoutCopy =
    path.resolve(packageDir) === path.join(root, 'platform', 'create-ohif') &&
    fs.existsSync(path.join(root, 'pnpm-workspace.yaml')) &&
    fs.existsSync(path.join(root, 'platform', 'app', 'pluginConfig.json'));
  if (!isCheckoutCopy) {
    return null;
  }
  // This runs as the bin loads, so an unreadable root package.json falls back
  // to the package's own version rather than breaking every command.
  try {
    const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

const TEMPLATES = ['workspace', 'extension', 'mode', 'deployment'];
const NAME_RE = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const SCOPE_RE = /^@[a-z0-9-~][a-z0-9-._~]*$/;

// The module table: multiselect options, --modules validation,
// marker pruning, and file deletion all key off this map.
const MODULES = {
  viewport: {
    hint: 'render a display set (getViewportModule)',
    files: ['src/getViewportModule.tsx', 'src/viewports/ExampleViewport.tsx'],
  },
  panel: {
    hint: 'side panel (getPanelModule)',
    files: ['src/getPanelModule.tsx', 'src/panels/ExamplePanel.tsx'],
  },
  commands: {
    hint: 'commands (getCommandsModule)',
    files: ['src/commandsModule.ts'],
  },
  sopClassHandler: {
    hint: 'extend the display sets of a split rule (getSopClassHandlerModule + the rule)',
    files: ['src/getSopClassHandlerModule.ts', 'src/getCustomizationModule.ts'],
  },
  toolbar: {
    hint: 'toolbar evaluators (getToolbarModule)',
    files: ['src/getToolbarModule.tsx'],
  },
  hangingProtocol: {
    hint: 'hanging protocols (getHangingProtocolModule)',
    files: ['src/getHangingProtocolModule.ts'],
  },
};
const MODULE_KEYS = Object.keys(MODULES);

const USAGE = `create-ohif ${selfVersion}

Usage: create-ohif [name] [options]
       create-ohif migrate <path> [--dry-run]

  -t, --template <workspace|extension|mode|deployment>
      --scope <@scope>   prepended when the positional name is unscoped; quote it ('@acme')
      --modules <csv>    extension only; subset of: ${MODULE_KEYS.join(',')}
      --in-tree          scaffold into extensions/|modes/ of the enclosing OHIF checkout
      --dir <path>       parent folder for the new package's folder (default: the
                         current folder); ignored with --in-tree
  -y, --yes              non-interactive; requires name and --template;
                         defaults: modules=viewport, description auto
      --help             print this message
      --version          print the create-ohif version

migrate: ports a CLI-era (ohif-cli) standalone extension or mode at <path> to the
current plugin contract. --dry-run prints the full migration report without
touching any file; that report is the migration checklist.
Inside an OHIF checkout (<path> directly in its extensions/ or modes/), it
leaves the plugin the way --in-tree scaffolds one.
`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function findAncestor(startDir, predicate) {
  let dir = path.resolve(startDir);
  for (;;) {
    if (predicate(dir)) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

// OHIF checkout detection: a directory containing BOTH markers.
function findCheckoutRoot(from) {
  return findAncestor(
    from,
    dir =>
      fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')) &&
      fs.existsSync(path.join(dir, 'platform', 'app', 'pluginConfig.json'))
  );
}

// The root (an OHIF checkout or a workspace, found by findRoot) whose
// extensions/ or modes/ folder directly holds pluginDir, or null. Both the
// scaffolder and migrate decide a plugin's context with it.
function rootHoldingPlugin(pluginDir, findRoot) {
  const parentDir = path.dirname(pluginDir);
  const root = findRoot(parentDir);
  if (root === null) {
    return null;
  }
  const inSection = ['extensions', 'modes'].some(
    section => path.relative(path.join(root, section), parentDir) === ''
  );
  return inSection ? root : null;
}

// Workspace detection: a directory containing the committed manifest.
function findWorkspaceRoot(from) {
  return findAncestor(from, dir => fs.existsSync(path.join(dir, 'ohif.config.json')));
}

// Peer range for standalone scaffolds: ">=<major>.<minor>.0-beta.0 <<major+1>".
// A caret prerelease range (^3.13.0-beta.N) would exclude both earlier-beta
// hosts (version.txt lags the manifest version) and the eventual stable line.
function hostPeerRange(version) {
  const [major, minor] = version.split('.');
  return `>=${major}.${minor}.0-beta.0 <${Number(major) + 1}`;
}

// The major line of a version or a simple range ("^3.32.5" -> "3"; for 0.x the
// minor counts, "0.52.0" -> "0.52"), or null when it names no version
// ("workspace:*", "latest", a URL).
function versionLine(spec) {
  const match = typeof spec === 'string' && spec.match(/^[\^~>=v\s]*(\d+)\.(\d+)/);
  if (!match) {
    return null;
  }
  return match[1] === '0' ? `0.${match[2]}` : match[1];
}

// The caret range for a major line: "5" -> "^5.0.0", "0.52" -> "^0.52.0".
function lineRange(line) {
  return line.startsWith('0.') ? `^${line}.0` : `^${line}.0.0`;
}

// The exact versions an OHIF checkout installs, from the dependencies of
// CHECKOUT_VERSION_SOURCES, which pin exact versions. A name two of them
// disagree on is left out, as is anything not pinned.
function checkoutVersions(checkoutRoot) {
  const found = {};
  const conflicting = new Set();
  for (const dir of CHECKOUT_VERSION_SOURCES) {
    let deps;
    try {
      deps = JSON.parse(fs.readFileSync(path.join(checkoutRoot, dir, 'package.json'), 'utf8')).dependencies;
    } catch {
      continue;
    }
    for (const [name, spec] of Object.entries(deps ?? {})) {
      if (!EXACT_VERSION.test(spec)) {
        continue;
      }
      if (name in found && found[name] !== spec) {
        conflicting.add(name);
      }
      found[name] ??= spec;
    }
  }
  for (const name of conflicting) {
    delete found[name];
  }
  return found;
}

function parseModulesCsv(csv) {
  // Commas and/or whitespace: PowerShell turns an unquoted viewport,panel into
  // a list, which reaches us as the single argument "viewport panel".
  const keys = csv
    .split(/[\s,]+/)
    .map(part => part.trim())
    .filter(Boolean);
  const unknown = keys.filter(key => !MODULE_KEYS.includes(key));
  if (unknown.length > 0) {
    fail(`Unknown module(s): ${unknown.join(', ')}. Allowed: ${MODULE_KEYS.join(', ')}`);
  }
  return [...new Set(keys)];
}

async function loadPrompts() {
  try {
    return await import('@clack/prompts');
  } catch {
    fail(
      'Interactive prompts need the @clack/prompts dependency, which is not installed.\n' +
        'Either install dependencies (pnpm install) or run non-interactively with flags:\n\n' +
        USAGE
    );
  }
}

// ---------------------------------------------------------------------------
// Copy / rename / substitute engine
// ---------------------------------------------------------------------------

function listEntries(root) {
  const out = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const entryPath = path.join(dir, entry.name);
      out.push({ path: entryPath, isDirectory: entry.isDirectory() });
      if (entry.isDirectory()) {
        walk(entryPath);
      }
    }
  };
  walk(root);
  return out;
}

function listFiles(root) {
  return listEntries(root)
    .filter(entry => !entry.isDirectory)
    .map(entry => entry.path);
}

// Rename pass: a single leading underscore becomes a dot (_npmrc -> .npmrc,
// _rspack/ -> .rspack/). Deepest-first so children keep valid paths while
// their parent directory is renamed. __double-underscore names are untouched.
function renamePass(root) {
  const entries = listEntries(root).sort((a, b) => b.path.length - a.path.length);
  for (const entry of entries) {
    const base = path.basename(entry.path);
    if (/^_(?!_)/.test(base)) {
      fs.renameSync(entry.path, path.join(path.dirname(entry.path), `.${base.slice(1)}`));
    }
  }
}

// Substitution pass: every emitted file is UTF-8 text (template invariant).
function substitutePass(root, tokens) {
  for (const file of listFiles(root)) {
    const text = fs.readFileSync(file, 'utf8');
    let next = text;
    for (const [token, value] of Object.entries(tokens)) {
      next = next.replaceAll(`{{${token}}}`, value);
    }
    if (next !== text) {
      fs.writeFileSync(file, next);
    }
  }
}

// Module pruning pass (extension only): delete unselected module files,
// drop their marker blocks from src/index.tsx wholesale, and strip the bare
// marker lines of selected modules.
function pruneModulesPass(targetDir, selectedModules) {
  for (const [key, def] of Object.entries(MODULES)) {
    if (selectedModules.includes(key)) {
      continue;
    }
    for (const rel of def.files) {
      fs.rmSync(path.join(targetDir, rel), { force: true });
    }
  }
  // Drop now-empty directories under src/ (e.g. src/viewports after pruning).
  const srcDir = path.join(targetDir, 'src');
  const dirs = listEntries(srcDir)
    .filter(entry => entry.isDirectory)
    .sort((a, b) => b.path.length - a.path.length);
  for (const dir of dirs) {
    if (fs.readdirSync(dir.path).length === 0) {
      fs.rmdirSync(dir.path);
    }
  }

  const indexPath = path.join(targetDir, 'src', 'index.tsx');
  const lines = fs.readFileSync(indexPath, 'utf8').split('\n');
  const kept = [];
  let skippingKey = null;
  for (const line of lines) {
    const trimmed = line.trim();
    const open = trimmed.match(/^\/\/ <ohif-module:([A-Za-z]+)>$/);
    const close = trimmed.match(/^\/\/ <\/ohif-module:([A-Za-z]+)>$/);
    if (skippingKey !== null) {
      if (close && close[1] === skippingKey) {
        skippingKey = null;
      }
      continue;
    }
    if (open) {
      if (!selectedModules.includes(open[1])) {
        skippingKey = open[1];
      }
      continue; // marker line is dropped either way
    }
    if (close) {
      continue;
    }
    kept.push(line);
  }
  const result = kept.join('\n');
  if (result.includes('<ohif-module:')) {
    throw new Error('Internal error: a module marker survived the pruning pass in src/index.tsx');
  }
  fs.writeFileSync(indexPath, result);
}

// In-tree transform pass: monorepo root .npmrc/pnpm-workspace govern
// installs, and rspack/react/typescript/css tooling resolve from the hoisted
// root node_modules, so the scaffold keeps only the minimal devDeps.
function inTreeTransformPass(targetDir, checkoutRoot) {
  // The root's .npmrc and pnpm-workspace.yaml govern; a nested copy of the
  // standalone template's settings could make pnpm treat this folder as its
  // own workspace root when a command runs from inside it.
  fs.rmSync(path.join(targetDir, '.npmrc'), { force: true });
  fs.rmSync(path.join(targetDir, 'pnpm-workspace.yaml'), { force: true });
  const pkgPath = path.join(targetDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  // In-tree plugins are app-only: verify-tarballs requires every non-SDK
  // workspace package to be private, and they version in lockstep with the repo.
  pkg.private = true;
  const rootPkgPath = path.join(checkoutRoot, 'package.json');
  if (fs.existsSync(rootPkgPath)) {
    const rootVersion = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')).version;
    if (typeof rootVersion === 'string') {
      pkg.version = rootVersion;
    }
  }
  pkg.devDependencies = { 'cross-env': '7.0.3', vitest: '3.2.7' };
  if (pkg.scripts) {
    delete pkg.scripts.typecheck;
  }
  // The checkout's root package.json pins pnpm for every package in it.
  delete pkg.packageManager;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
}

function assertNoTokensPass(targetDir) {
  for (const file of listFiles(targetDir)) {
    if (fs.readFileSync(file, 'utf8').includes('{{')) {
      throw new Error(
        `Internal error: unsubstituted template token left in ${path.relative(targetDir, file)}`
      );
    }
  }
}

// Scaffolding an extension/mode inside a workspace appends it to the
// committed manifest so the harness links it on the next `pnpm dev`.
function appendToWorkspaceManifest(workspaceRoot, name, pluginFolder) {
  const manifestPath = path.join(workspaceRoot, 'ohif.config.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.plugins)) {
    manifest.plugins = [];
  }
  if (!manifest.plugins.some(plugin => plugin && plugin.packageName === name)) {
    manifest.plugins.push({ packageName: name, directory: `./${pluginFolder}` });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  }
}

// ---------------------------------------------------------------------------
// Summary output
// ---------------------------------------------------------------------------

function relativeOrAbsolute(targetDir) {
  const relative = path.relative(process.cwd(), targetDir);
  return !relative || relative.startsWith('..') ? targetDir : relative;
}

// A path for a printed command: double-quoted when it holds anything beyond
// plain path characters. That covers a space (every shell splits on it) and a
// Windows backslash (an escape when unquoted in bash), and double quotes read
// the same for these in bash, PowerShell and cmd.
function shellPath(p) {
  return /^[\w@%+=:,./~-]+$/.test(p) ? p : `"${p}"`;
}

function printSummary({ context, template, name, dirName, targetDir, checkoutRoot }) {
  const lines = [`\nScaffolded ${name} at ${targetDir}\n`];
  // One command per line: Windows PowerShell 5.1 rejects `&&`.
  const cdLine = `  cd ${shellPath(relativeOrAbsolute(targetDir))}`;
  if (context === 'in-tree') {
    const section = template === 'extension' ? 'extensions' : 'modes';
    lines.push(
      `Add this line to platform/app/pluginConfig.json under "${section}":`,
      `  { "packageName": "${name}" }`,
      `Or run the automated alternative: pnpm plugin add ${name}`,
      '',
      'Then register the new workspace package (a deliberate lockfile update) and start the viewer:',
      '  pnpm run install:update-lockfile',
      '  pnpm dev',
      '',
      `(checkout root: ${checkoutRoot})`
    );
  } else if (context === 'workspace') {
    lines.push(
      'Added to ohif.config.json (the committed workspace manifest).',
      'Run `pnpm dev` at the workspace root to link it into the harness and start the viewer.'
    );
  } else if (template === 'workspace') {
    lines.push(
      'Next steps:',
      cdLine,
      '  pnpm install',
      '  pnpm dev',
      '',
      'ohif.config.json is the committed manifest (pinned OHIF version, plugins, app config);',
      'the .ohif/ harness is machine-managed, gitignored, and disposable.'
    );
  } else if (template === 'deployment') {
    lines.push(
      'Next steps:',
      cdLine,
      '  edit app-config.js, then start the viewer with its contents:',
      '    APP_CONFIG="$(cat app-config.js)" docker compose up'
    );
  } else {
    // Versioned path: the image serves /plugins/<name>/<version>/ as immutable.
    const scaffoldedVersion = JSON.parse(
      fs.readFileSync(path.join(targetDir, 'package.json'), 'utf8')
    ).version;
    const descriptor = [
      '  {',
      `    "packageName": "${name}",`,
      `    "importPath": "/plugins/${dirName}/${scaffoldedVersion}/index.umd.js",`,
      `    "globalName": "${name}",`,
      `    "coreVersionRange": "${hostPeerRange(selfVersion)}"`,
      '  }',
    ];
    lines.push(
      'Next steps:',
      cdLine,
      '  pnpm install',
      '  pnpm build',
      '',
      `Load at runtime (app-config.js, under "${template === 'extension' ? 'extensions' : 'modes'}"):`,
      ...descriptor,
      '',
      'The <version>/ path segment is optional. It is the convention the nginx config',
      'in the ohif/app image keys its cache rules off: versioned paths are sent as',
      'immutable (browsers keep them for a year; publish changes under a new version),',
      'unversioned paths as no-cache.',
      '',
      'Or link a local checkout via platform/app/pluginConfig.json (directory mode):',
      `  { "packageName": "${name}", "directory": "~/path/to/${dirName}" }`
    );
  }
  console.log(lines.join('\n'));
}

// ---------------------------------------------------------------------------
// migrate subcommand: port a CLI-era standalone extension/mode to the
// current plugin contract. Two report categories:
//   [rewrite] / [ok] — items migrate owns and applies automatically
//   [flag]           — items migrate must never rewrite (manual follow-up)
// --dry-run computes everything and prints the same report without writing;
// that report IS the migration checklist.
// ---------------------------------------------------------------------------

const CONTRACT_UMD = 'dist/index.umd.js';
const CONTRACT_FILES = ['dist', 'src', 'public', 'README.md'];
const CONTRACT_DEV_SCRIPT =
  'cross-env NODE_ENV=development rspack build --config .rspack/rspack.prod.js --watch';
const CONTRACT_BUILD_SCRIPT =
  'cross-env NODE_ENV=production rspack build --config .rspack/rspack.prod.js';
// Webpack-5-era build tooling: superseded wholesale by the .rspack/ config.
const WEBPACK_TOOLING = [
  'webpack',
  'webpack-cli',
  'webpack-merge',
  'babel-loader',
  'clean-webpack-plugin',
  'copy-webpack-plugin',
  '@svgr/webpack',
  'eslint-loader',
];
// Babel packages only babel.config.js uses, which the .rspack build ignores.
// They are named in the babel flag, never pinned. (babel-loader is in
// WEBPACK_TOOLING; babel-jest is left alone, since tests may still use Babel.)
const isBabelPackage = name => name.startsWith('@babel/') || /^babel-(plugin|preset)-/.test(name);
// devDependencies the vendored .rspack config needs at build time (extension
// additionally compiles CSS through postcss/tailwind).
// Exact pins, matching OHIF's convention (ranges only in peerDependencies) and
// the versions the monorepo itself builds with where it has them.
// An exact semver version, optionally with a prerelease tag (e.g. 3.14.0-beta.37).
const EXACT_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const MIGRATE_DEV_DEPS = {
  extension: {
    '@rspack/cli': '2.1.10',
    '@rspack/core': '2.1.10',
    'cross-env': '7.0.3',
    'css-loader': '6.11.0',
    postcss: '8.5.28',
    'postcss-loader': '8.2.1',
    'style-loader': '4.0.0',
    tailwindcss: '3.2.4',
  },
  mode: {
    '@rspack/cli': '2.1.10',
    '@rspack/core': '2.1.10',
    'cross-env': '7.0.3',
  },
};
// The host's shared third-party packages (see .rspack/pluginExternals.js), by
// the major line runtime plugins are built against (for a 0.x package, its
// minor). This file is the contract's one list: the repo's
// platform/app/src/runtimeShared.test.js checks the viewer's installed copies
// against it, and moving one needs a migration-guide entry. Exact versions
// change too often to keep here; in-tree, migrate reads them from the checkout.
const HOST_SHARED_MAJORS = JSON.parse(
  fs.readFileSync(new URL('../host-shared-majors.json', import.meta.url), 'utf8')
);
const SHARED_THIRD_PARTY = Object.keys(HOST_SHARED_MAJORS);
// The checkout packages whose dependencies pin the versions the viewer
// installs: the app itself and the SDK packages.
const CHECKOUT_VERSION_SOURCES = [
  'platform/app',
  'platform/core',
  'platform/ui-next',
  'platform/i18n',
  'extensions/default',
  'extensions/cornerstone',
];
// The only @ohif deep imports the published contract resolves (ui-next
// subpath exports); everything else under @ohif/<pkg>/ is an internal. These
// resolve compiled in, but a runtime bundle gets @ohif packages from window by
// package name only, so migrate flags them as compiled-in only.
const SANCTIONED_OHIF_SUBPATHS = [
  '@ohif/ui-next/tailwind.config',
  '@ohif/ui-next/lib/',
  '@ohif/ui-next/components/',
];
// The OHIF app's own import aliases (.rspack/resolveConfig.js). They resolve
// only in an OHIF checkout's build, never in a plugin's own build.
// tests/migrate.test.mjs checks this list against resolveConfig.js.
const APP_ALIASES = ['@', '@components', '@hooks', '@routes', '@state'];
// The @ohif packages published to npm as libraries (the SDK), so the only ones
// a plugin's peer can be installed from. tests/migrate.test.mjs checks this
// list against publishedSdkPackages in .rspack/pluginExternals.js, which
// scripts/verify-tarballs.mjs uses as the published set.
const PUBLISHED_OHIF_PACKAGES = [
  '@ohif/core',
  '@ohif/ui-next',
  '@ohif/i18n',
  '@ohif/extension-default',
  '@ohif/extension-cornerstone',
];

// The plugin's kind: its ohif-mode/ohif-extension keyword, else, inside a
// checkout, the section folder it sits in ('extensions' or 'modes'). With
// neither it returns null and migrate refuses rather than guess from the
// name: the keyword migrate writes is what pnpm run plugin add files the
// plugin under.
function detectPluginKind(pkg, section) {
  const keywords = Array.isArray(pkg.keywords) ? pkg.keywords : [];
  if (keywords.includes('ohif-mode')) {
    return 'mode';
  }
  if (keywords.includes('ohif-extension')) {
    return 'extension';
  }
  if (section === 'modes') {
    return 'mode';
  }
  if (section === 'extensions') {
    return 'extension';
  }
  return null;
}

function detectSourceEntry(targetDir, pkg) {
  const candidates = [];
  if (typeof pkg.module === 'string' && pkg.module.startsWith('src/')) {
    candidates.push(pkg.module);
  }
  candidates.push('src/index.tsx', 'src/index.ts', 'src/index.jsx', 'src/index.js');
  return candidates.find(rel => fs.existsSync(path.join(targetDir, rel))) ?? null;
}

// Flag-only source scan: @ohif/ui imports (ui-next APIs differ), deep imports
// of OHIF internals, and relative imports escaping the package root. Tests
// under src/ name modules through Jest's and Vitest's mock helpers as well as
// through imports, so those calls are scanned too.
function scanSourceImports(targetDir, flags) {
  const srcDir = path.join(targetDir, 'src');
  if (!fs.existsSync(srcDir)) {
    return;
  }
  const importRe =
    /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s+|\b(?:jest\.(?:mock|doMock|requireActual|requireMock)|vi\.(?:mock|doMock|importActual|importMock))\s*\(\s*)['"]([^'"]+)['"]/g;
  const files = listFiles(srcDir).filter(file => /\.(js|jsx|ts|tsx|mjs|cjs)$/.test(file));
  for (const file of files) {
    // Forward slashes regardless of platform: the report is user-facing and its
    // paths are asserted verbatim by the tests.
    const rel = path.relative(targetDir, file).split(path.sep).join('/');
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      for (const match of line.matchAll(importRe)) {
        const spec = match[1];
        const at = `${rel}:${index + 1}`;
        if (spec === '@ohif/ui' || spec.startsWith('@ohif/ui/')) {
          flags.push(
            `${at} imports "${spec}" — @ohif/ui is legacy and the host does not provide it to plugins; port to @ohif/ui-next by hand (the APIs differ)`
          );
        } else if (APP_ALIASES.some(alias => spec === alias || spec.startsWith(`${alias}/`))) {
          flags.push(
            `${at} imports "${spec}", an alias inside the OHIF app — works only compiled into an OHIF checkout; a runtime bundle can't use it`
          );
        } else if (spec === '@ohif/app') {
          flags.push(
            `${at} imports "@ohif/app" — works only compiled into an OHIF checkout; a runtime bundle can't use it (the host doesn't share it)`
          );
        } else if (
          SANCTIONED_OHIF_SUBPATHS.some(
            prefix => spec === prefix || (prefix.endsWith('/') && spec.startsWith(prefix))
          )
        ) {
          flags.push(
            `${at} imports "${spec}", a @ohif/ui-next subpath — works only compiled into an OHIF checkout; a runtime bundle can't use it (import from @ohif/ui-next instead)`
          );
        } else if (/^@ohif\/[^/]+\//.test(spec)) {
          flags.push(
            `${at} imports OHIF internals outside the contract ("${spec}") — only bare @ohif/<package> entry points are host-provided`
          );
        } else if (spec.startsWith('.')) {
          const resolved = path.resolve(path.dirname(file), spec);
          if (resolved !== targetDir && !resolved.startsWith(targetDir + path.sep)) {
            flags.push(
              `${at} imports "${spec}", which resolves outside the package root — move the file into the package or replace it with a contract dependency`
            );
          }
        }
      }
    });
  }
}

// OHIF APIs that OHIF 3.15 (Cornerstone 6) removed or renamed and that a
// plugin's source names directly. Flag-only, like the import scan. Comment
// lines are skipped: the CLI templates describe getDisplaySetsFromSeries in one.
const REMOVED_APIS = [
  {
    pattern: /\bgetDisplaySetsFromSeries\b/,
    message:
      'uses getDisplaySetsFromSeries, which the display set service no longer calls (split rules make every display set) — give the SOP class handler handlerNames and an extendDisplaySet, and add a split rule that names the handler',
  },
  {
    pattern: /\bsopClassHandlerModule\.stack\b/,
    message:
      'names the "stack" SOP class handler, which is "@ohif/extension-default.sopClassHandlerModule.image" now — update sopClassHandlers and every displaySetsToDisplay',
  },
  {
    pattern: /\bsetDisplaySetsForViewports?\b/,
    message:
      'calls setDisplaySetsForViewport(s), which ViewportGridService no longer has — use viewportGridService.open(viewportId, displaySetInstanceUID), or setAssignments for whole pane assignments',
  },
  {
    pattern: /@ohif\/extension-cornerstone-dicom-(?:seg|rt|pmap)\.viewportModule\./,
    message:
      'names a SEG, RTSTRUCT or parametric map viewport, which no longer exists (they open in the Cornerstone viewport) — remove it from the layout; a missing viewport module stops the layout',
  },
  {
    pattern: /@ohif\/extension-measurement-tracking\.viewportModule\./,
    message:
      'names the retired tracking viewport. Use @ohif/extension-cornerstone.viewportModule.cornerstone and keep tracking in the mode',
  },
  {
    pattern:
      /\bgetViewportInfo\b|\bcornerstoneViewportService\??\.(?:getViewportOptions|getOrientation|findViewport\w*)\b/,
    message:
      'reads the old viewport record. Use getViewportState(id) for the assignment or getViewportDisplaySets(id) for mounted display sets',
  },
  {
    pattern:
      /\b(?:setViewportData|setVolumesForViewport)\b|\bcornerstoneViewportService\??\.(?:updateViewport|enableViewport|disableElement)\b/,
    message:
      'directly configures a viewport. Use viewportGridService.open or setAssignments and let the viewport host manage its lifetime',
  },
  {
    pattern:
      /\bcornerstoneCacheService\b|@ohif\/extension-cornerstone\.utilityModule\.volumeLoader\b/,
    message:
      'uses the removed Cornerstone cache service or volume loader. Use displaySetService.load(id) for derived data and assign image display sets by id',
  },
  {
    pattern:
      /\b(?:getViewportAdapter|isNextViewport|isNextViewportsEnabled|PublicViewportOptions)\b/,
    message:
      'uses the removed viewport adapter. Use cornerstoneViewportService.getCornerstoneViewport(id) for the native viewport and pane assignments for layout',
  },
  {
    pattern: /\b(?:getDisplaySetCache|_addDisplaySetsToCache)\b/,
    message:
      'uses the former display set cache. Read getActiveDisplaySets(), getDisplaySetsBy(predicate) or getDisplaySetByUID(id), and register generated rows with addDisplaySets',
  },
  {
    pattern: /\b(?:onElementEnabled|setViewportIsReady|publishViewportsReady)\b/,
    message:
      'uses the old viewport readiness API. Call the host prop onViewportReady when the current assignment is ready',
  },
  {
    pattern: /\buseToggleOneUpViewportGridStore\b/,
    message: 'uses the former one-up store. Use viewportGridService.toggleOneUp instead',
  },
  {
    pattern:
      /\b(?:addRawMeasurement|annotationToMeasurement|addMeasurementSchemaKeys|updateColorMeasurement)\b|\bmeasurementService\??\.getAnnotation\b/,
    message:
      'uses the old measurement store. Register a mapper and create or read the native annotation in its collection. MeasurementService projects that state',
  },
  {
    pattern:
      /\b(?:jumpToSegmentCenter|jumpToSegmentNext)\b|\bsegmentationService\??\.highlightSegment\b/,
    message:
      'uses the old segment navigation API. Use segmentationService.jumpToSegment(id, index, { viewportId, direction, highlight })',
  },
  {
    pattern: /\baddOrUpdateSegmentation\b/,
    message:
      'uses the old segmentation mirror. Use createLabelmapForDisplaySet or createContourForDisplaySet for new segmentations, and native segmentation state for edits',
  },
  {
    pattern:
      /\b(?:viewportNotification\.hydrate(?:SEG|RT|SR)?Message|measurement\.promptHydrateStructuredReport|cornerstone\.segmentation\.autoHydrateViewportTypes|onBeforeSRHydration|hydrateSecondaryDisplaySet|hydrateStructuredReport)\b/,
    message:
      'uses a retired hydration hook or prompt. Open the original read-only and make an editable copy explicitly',
  },
  {
    pattern: /['"]@ohif\/(?:seg|sr)['"]/,
    message:
      'uses a removed hanging protocol. Assign the derived display set with viewportGridService.open in the image pane',
  },
];

function scanRemovedApis(targetDir, flags) {
  const srcDir = path.join(targetDir, 'src');
  if (!fs.existsSync(srcDir)) {
    return;
  }
  const files = listFiles(srcDir).filter(file => /\.(js|jsx|ts|tsx|mjs|cjs)$/.test(file));
  for (const file of files) {
    const rel = path.relative(targetDir, file).split(path.sep).join('/');
    fs.readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (/^\s*(\/\/|\/\*|\*)/.test(line)) {
          return;
        }
        for (const { pattern, message } of REMOVED_APIS) {
          if (pattern.test(line)) {
            flags.push(`${rel}:${index + 1} ${message}`);
          }
        }
      });
  }
}

function readTemplateFile(kind, rel) {
  return fs.readFileSync(new URL(`../templates/${kind}/${rel}`, import.meta.url), 'utf8');
}

// The setting lines of an .npmrc or pnpm-workspace.yaml: comments and blank
// lines dropped, whitespace trimmed.
function settingLines(text) {
  return text
    .split(/\r?\n/)
    .map(line => line.replace(/^\s*[#;].*$|\s+#.*$/, '').trim())
    .filter(Boolean);
}

// Whether a JS/TS file under src/ or at the package root matches pattern.
// node_modules, dist and the .webpack/ config migrate replaces are not read.
function sourceMentions(targetDir, pattern) {
  const srcDir = path.join(targetDir, 'src');
  const files = [
    ...(fs.existsSync(srcDir)
      ? fs.readdirSync(srcDir, { recursive: true }).map(rel => path.join(srcDir, rel))
      : []),
    ...fs.readdirSync(targetDir).map(name => path.join(targetDir, name)),
  ];
  return files
    .filter(file => /\.[cm]?[jt]sx?$/.test(file) && fs.statSync(file).isFile())
    .some(file => pattern.test(fs.readFileSync(file, 'utf8')));
}

async function runMigrate(targetDir, dryRun) {
  targetDir = path.resolve(targetDir);
  const pkgPath = path.join(targetDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    fail(`migrate: no package.json at ${targetDir}`);
  }
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch (error) {
    fail(`migrate: could not parse ${pkgPath}: ${error.message}`);
  }
  if (!pkg.name) {
    fail(`migrate: ${pkgPath} has no "name" field`);
  }

  // Inside an OHIF checkout the plugin is a workspace package, and migrate
  // leaves it as `create-ohif --in-tree` scaffolds one (inTreeTransformPass):
  // workspace:* @ohif peers, private and the checkout's version, no toolchain
  // devDependencies and no pnpm settings files of its own.
  const checkoutRoot = rootHoldingPlugin(targetDir, findCheckoutRoot);
  const inTree = checkoutRoot !== null;
  // rootHoldingPlugin accepts only a plugin directly in extensions/ or modes/.
  const section = inTree
    ? ['extensions', 'modes'].find(
        name => path.relative(path.join(checkoutRoot, name), path.dirname(targetDir)) === ''
      )
    : null;
  const kind = detectPluginKind(pkg, section);
  if (kind === null) {
    fail(
      `migrate: ${pkgPath} has no "ohif-extension" or "ohif-mode" keyword, so migrate can't tell whether this is an extension or a mode.\n` +
        'Add "keywords": ["ohif-extension"] or "keywords": ["ohif-mode"] to package.json and re-run.'
    );
  }
  const keyword = kind === 'extension' ? 'ohif-extension' : 'ohif-mode';
  const ohifPeerRange = inTree ? 'workspace:*' : hostPeerRange(selfVersion);
  const ohifPeerReason = inTree
    ? "an in-tree plugin uses the checkout's own OHIF packages"
    : "the OHIF versions this plugin supports, taken from create-ohif's version";
  const changes = []; // [rewrite]/[ok] lines, in checklist order
  const flags = []; // [flag] lines — never rewritten automatically
  const fileOps = []; // applied only when !dryRun, after package.json is written
  const next = JSON.parse(JSON.stringify(pkg));
  const note = (done, text) => changes.push(`${done ? '[rewrite]' : '[ok]     '} ${text}`);

  // -- package.json: main / module -----------------------------------------
  if (next.main !== CONTRACT_UMD) {
    note(
      true,
      `package.json main: ${JSON.stringify(next.main)} -> "${CONTRACT_UMD}" (the .rspack build emits dist/index.umd.js; the CLI-era dist/umd/<name>/ path is gone)`
    );
    next.main = CONTRACT_UMD;
  } else {
    note(false, `package.json main already "${CONTRACT_UMD}"`);
  }
  const entry = detectSourceEntry(targetDir, pkg);
  if (entry === null) {
    flags.push(
      'no src/index.{tsx,ts,jsx,js} entry found — the vendored .rspack/rspack.prod.js expects one; point its "entry" at your real entry file'
    );
  } else if (next.module !== entry) {
    note(
      true,
      `package.json module: ${JSON.stringify(next.module)} -> "${entry}" (working-tree module must point at the src entry; directory-mode loading resolves it)`
    );
    next.module = entry;
  } else {
    note(false, `package.json module already points at the src entry ("${entry}")`);
  }

  // -- package.json: files / keywords / publishConfig -----------------------
  if (JSON.stringify(next.files) !== JSON.stringify(CONTRACT_FILES)) {
    note(
      true,
      `package.json files: -> ${JSON.stringify(CONTRACT_FILES)} (src must ship for directory-mode consumers)`
    );
    next.files = [...CONTRACT_FILES];
  } else {
    note(false, `package.json files already ${JSON.stringify(CONTRACT_FILES)}`);
  }
  const keywords = Array.isArray(next.keywords) ? next.keywords : [];
  const folderKind = { extensions: 'extension', modes: 'mode' }[section];
  if (folderKind !== undefined && folderKind !== kind) {
    flags.push(
      `package.json keywords say "${keyword}", but the plugin is in the checkout's ${section}/ folder — one of them is wrong; migrate went by the keyword, and so does pnpm run plugin add`
    );
  }
  if (!keywords.includes(keyword)) {
    note(true, `package.json keywords: add "${keyword}" (registry discovery + plugin doctor key off it)`);
    next.keywords = [...keywords, keyword];
  } else {
    note(false, `package.json keywords already contains "${keyword}"`);
  }
  // The CLI template set repository to OHIF's own repo, so npm would link a
  // third-party plugin to OHIF/Viewers. Drop that value (a new scaffold has no
  // repository); any other value, or one with a directory (a package that does
  // live in that repo), is the author's and stays.
  const repoUrl =
    typeof next.repository === 'string'
      ? next.repository
      : next.repository && !next.repository.directory
        ? next.repository.url
        : undefined;
  const isOhifRepo =
    typeof repoUrl === 'string' &&
    /^(github:)?OHIF\/Viewers$|^(git\+)?https?:\/\/github\.com\/OHIF\/Viewers(\.git)?\/?$/i.test(
      repoUrl.trim()
    );
  if (isOhifRepo) {
    note(
      true,
      `package.json repository: drop ${JSON.stringify(repoUrl)} (the CLI template's value; npm would link to OHIF's repo) — add your own repository if you want npm to link to your source`
    );
    delete next.repository;
  }
  const publishConfig = { access: 'public', main: CONTRACT_UMD, module: CONTRACT_UMD };
  const mergedPublishConfig = { ...(next.publishConfig ?? {}), ...publishConfig };
  if (JSON.stringify(next.publishConfig) !== JSON.stringify(mergedPublishConfig)) {
    note(
      true,
      `package.json publishConfig: field overrides -> ${JSON.stringify(publishConfig)} (pnpm rewrites main/module at publish time; npm CLI ignores this — publish with pnpm)`
    );
    next.publishConfig = mergedPublishConfig;
  } else {
    note(false, 'package.json publishConfig already carries the dist overrides');
  }

  // -- package.json: private / version (in-tree only) -----------------------
  // As inTreeTransformPass: an in-tree plugin is app-only (verify-tarballs
  // requires every non-SDK workspace package to be private) and versions in
  // lockstep with the checkout.
  if (inTree) {
    if (next.private !== true) {
      note(
        true,
        'package.json private: -> true (an in-tree plugin is app-only; the repo checks that every non-SDK workspace package is private)'
      );
      next.private = true;
    } else {
      note(false, 'package.json private already true');
    }
    const rootPkgPath = path.join(checkoutRoot, 'package.json');
    const rootVersion = fs.existsSync(rootPkgPath)
      ? JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')).version
      : undefined;
    if (typeof rootVersion === 'string' && next.version !== rootVersion) {
      note(
        true,
        `package.json version: ${JSON.stringify(next.version)} -> "${rootVersion}" (in-tree plugins take the checkout's version)`
      );
      next.version = rootVersion;
    } else if (typeof rootVersion === 'string') {
      note(false, `package.json version already the checkout's ("${rootVersion}")`);
    }
  }

  // -- package.json: engines -------------------------------------------------
  // engines.node follows the template unless the package already asks for a
  // higher floor (a single ">=" range at or above the template's major). The
  // CLI-era npm and yarn entries go: the package uses pnpm now.
  const templateNode = JSON.parse(readTemplateFile(kind, 'package.json')).engines.node;
  const engines = next.engines ?? {};
  const floorMajor = range => {
    const match = typeof range === 'string' && range.trim().match(/^>=\s*(\d+)(?:\.\d+){0,2}$/);
    return match ? Number(match[1]) : null;
  };
  if (engines.node === templateNode) {
    note(false, `package.json engines.node already "${templateNode}"`);
  } else if (floorMajor(engines.node) !== null && floorMajor(engines.node) >= floorMajor(templateNode)) {
    note(false, `package.json engines.node: keep ${JSON.stringify(engines.node)} (at or above the template's "${templateNode}")`);
  } else {
    note(true, `package.json engines.node: ${JSON.stringify(engines.node)} -> "${templateNode}" (the template's value)`);
    engines.node = templateNode;
  }
  for (const name of ['npm', 'yarn']) {
    if (name in engines) {
      note(true, `package.json engines.${name}: drop ${JSON.stringify(engines[name])} (the package uses pnpm)`);
      delete engines[name];
    }
  }
  next.engines = engines;

  // -- package.json: peerDependencies ---------------------------------------
  const peers = next.peerDependencies ?? {};
  const deps = next.dependencies ?? {};
  const devDeps = next.devDependencies ?? {};
  // @ohif packages outside peerDependencies. In-tree they stay where they are
  // and link the checkout's copy through workspace:*; a range would install a
  // published one instead (a checkout's prerelease version satisfies no
  // ordinary range). Outside a checkout the host provides them, so a
  // dependency becomes a peer, as does a workspace:* devDependency, which
  // can't be installed there; a dev copy at a real version stays (for types).
  for (const [section, entries] of [
    ['dependencies', deps],
    ['devDependencies', devDeps],
  ]) {
    for (const [name, spec] of Object.entries(entries)) {
      if (!name.startsWith('@ohif/')) {
        continue;
      }
      if (inTree) {
        if (spec !== 'workspace:*') {
          note(
            true,
            `package.json ${section}["${name}"]: ${JSON.stringify(spec)} -> "workspace:*" (${ohifPeerReason}; a range would install a published copy)`
          );
          entries[name] = 'workspace:*';
        }
        continue;
      }
      if (section === 'devDependencies' && !spec.startsWith('workspace:')) {
        continue;
      }
      delete entries[name];
      if (name in peers) {
        note(true, `package.json ${section}: drop "${name}" ${JSON.stringify(spec)} (already a peer; the host provides it)`);
      } else {
        note(
          true,
          `package.json ${section}: move "${name}" ${JSON.stringify(spec)} to peerDependencies "${ohifPeerRange}" (the host provides it${
            spec.startsWith('workspace:') ? '; outside a checkout workspace:* cannot be installed' : ''
          })`
        );
        peers[name] = ohifPeerRange;
      }
    }
  }
  if ('@ohif/ui' in peers) {
    note(
      true,
      'package.json peerDependencies: drop "@ohif/ui" (legacy; the host does not provide it to runtime plugins — use @ohif/ui-next)'
    );
    delete peers['@ohif/ui'];
  } else {
    note(false, 'package.json peerDependencies: no legacy "@ohif/ui" peer');
  }
  if ('@ohif/app' in peers) {
    note(
      true,
      'package.json peerDependencies: drop "@ohif/app" (never a peer: the host is the app, and the published @ohif/app is the built viewer, not a library)'
    );
    delete peers['@ohif/app'];
  }
  // Peers on @ohif packages outside the published SDK still resolve in a
  // checkout, so they're kept (and rewritten below), but flagged. The wording
  // doesn't assume the package was ever on npm or is an extension: a fork's
  // own @ohif library lands here too.
  const unpublished = Object.keys(peers).filter(
    name => name.startsWith('@ohif/') && !PUBLISHED_OHIF_PACKAGES.includes(name)
  );
  if (unpublished.length > 0) {
    flags.push(
      `package.json peerDependencies: ${unpublished.join(', ')} ${unpublished.length === 1 ? 'is' : 'are'} not published to npm — fine compiled into an OHIF checkout; as a runtime bundle, an import from an extension needs that extension loaded first (list it in window.config.extensions) or an extensionManager.getModuleEntry(…) lookup instead, and an import from a library needs the viewer to share it (see "Sharing more libraries from a fork" in the runtime plugins docs)`
    );
  }
  for (const name of Object.keys(peers)) {
    if (name.startsWith('@ohif/') && peers[name] !== ohifPeerRange) {
      note(
        true,
        `package.json peerDependencies["${name}"]: ${JSON.stringify(peers[name])} -> "${ohifPeerRange}" (${ohifPeerReason})`
      );
      peers[name] = ohifPeerRange;
    }
  }
  if (!('@ohif/core' in peers)) {
    note(true, `package.json peerDependencies: add "@ohif/core": "${ohifPeerRange}"`);
    peers['@ohif/core'] = ohifPeerRange;
  }
  // Shared packages whose version migrate changes, for the note at the end of
  // the report.
  const versionRewrites = new Set();
  // Entries the shared-package checks below already flag, so the exact-version
  // flag further down doesn't name them again.
  const sharedFlagged = new Set();
  // The plugin's own cornerstone line before migrate changes it: the other
  // @cornerstonejs packages on that line were released with it.
  const oldCornerstoneLine = ['peerDependencies', 'dependencies', 'devDependencies']
    .map(section => versionLine(pkg[section]?.['@cornerstonejs/core']))
    .find(Boolean);
  let hostCornerstone;
  if (inTree) {
    // In-tree, the shared packages stay in whichever section the plugin lists
    // them, as the repo's own plugins do. One on another major than the
    // checkout installs is set to the checkout's version.
    const installed = checkoutVersions(checkoutRoot);
    hostCornerstone = installed['@cornerstonejs/core'];
    for (const [section, entries] of [
      ['peerDependencies', peers],
      ['dependencies', deps],
      ['devDependencies', devDeps],
    ]) {
      for (const name of SHARED_THIRD_PARTY.filter(shared => shared in entries)) {
        const line = versionLine(entries[name]);
        if (!installed[name]) {
          flags.push(
            `package.json ${section}["${name}"]: the checkout's version of ${name} wasn't found (in the dependencies of ${CHECKOUT_VERSION_SOURCES.join(', ')}) — check ${JSON.stringify(entries[name])} against it by hand`
          );
          sharedFlagged.add(`${section}:${name}`);
        } else if (line !== null && line !== versionLine(installed[name])) {
          note(
            true,
            `package.json ${section}["${name}"]: ${JSON.stringify(entries[name])} -> "${installed[name]}" (the checkout installs ${name} ${installed[name]})`
          );
          entries[name] = installed[name];
          versionRewrites.add(name);
        }
      }
    }
  } else {
    // Outside a checkout, the shared packages follow the host's major line: a
    // peer on another line is set to it, and a dependency becomes a peer, since
    // the build leaves them external and an installed copy is never used. A
    // range already on the host's line keeps the author's floor; an exact
    // version on it becomes a caret range of itself, since an exact peer is met
    // by that one release only. A package the plugin never named stays
    // unnamed. A dev copy (for types and tests) is the author's: flagged when
    // on another line, not rewritten.
    for (const [name, line] of Object.entries(HOST_SHARED_MAJORS)) {
      const peerSpec = spec => {
        if (versionLine(spec) !== line) {
          // A stable ^6.0.0 range excludes the viewer's own prerelease.
          if (name.startsWith('@cornerstonejs/') && line === '6') {
            return '^6.0.0-beta.20';
          }
          return lineRange(line);
        }
        return EXACT_VERSION.test(spec) ? `^${spec}` : spec;
      };
      if (name in peers && peerSpec(peers[name]) !== peers[name]) {
        const onLine = versionLine(peers[name]) === line;
        note(
          true,
          `package.json peerDependencies["${name}"]: ${JSON.stringify(peers[name])} -> "${peerSpec(peers[name])}" (${onLine ? `an exact peer is met by that one release only, and the host may run another ${line}.x` : `the host shares ${name} ${line}`})`
        );
        if (!onLine) {
          versionRewrites.add(name);
        }
        peers[name] = peerSpec(peers[name]);
      }
      if (name in deps) {
        if (name in peers) {
          note(
            true,
            `package.json dependencies: drop "${name}" ${JSON.stringify(deps[name])} (it's already a peer, ${JSON.stringify(peers[name])}; the host provides ${name} ${line}, so an installed copy is never used)`
          );
        } else {
          note(
            true,
            `package.json dependencies: move "${name}" ${JSON.stringify(deps[name])} to peerDependencies "${peerSpec(deps[name])}" (the host provides ${name} ${line}; an installed copy is never used)`
          );
          if (versionLine(deps[name]) !== line) {
            versionRewrites.add(name);
          }
          peers[name] = peerSpec(deps[name]);
        }
        delete deps[name];
        if (!(name in devDeps)) {
          flags.push(
            `package.json devDependencies: ${name} is a peer now, and peers aren't installed — if your code or tests import it, add a ${line}.x release of it to devDependencies`
          );
        }
      }
      if (name in devDeps && versionLine(devDeps[name]) !== line) {
        flags.push(
          `package.json devDependencies["${name}"]: ${JSON.stringify(devDeps[name])} — the host runs ${name} ${line}; update your dev copy to a ${line}.x release`
        );
        sharedFlagged.add(`devDependencies:${name}`);
      }
    }
    hostCornerstone = `${HOST_SHARED_MAJORS['@cornerstonejs/core']}.x`;
  }
  // Cornerstone's packages are released together, so one the host doesn't share
  // (adapters, the image loader, …) still has to match the host's core. Those on
  // the plugin's old core line are flagged when that line changes.
  const newCornerstoneLine = inTree
    ? versionLine(hostCornerstone)
    : HOST_SHARED_MAJORS['@cornerstonejs/core'];
  if (oldCornerstoneLine && newCornerstoneLine && oldCornerstoneLine !== newCornerstoneLine) {
    for (const [section, entries] of [
      ['dependencies', deps],
      ['devDependencies', devDeps],
      ['peerDependencies', peers],
    ]) {
      for (const [name, spec] of Object.entries(entries)) {
        if (
          name.startsWith('@cornerstonejs/') &&
          !SHARED_THIRD_PARTY.includes(name) &&
          versionLine(spec) === oldCornerstoneLine
        ) {
          flags.push(
            `package.json ${section}["${name}"]: ${JSON.stringify(spec)} — cornerstone's packages are released together, and the host runs @cornerstonejs/core ${hostCornerstone}; update it to the same release`
          );
          sharedFlagged.add(`${section}:${name}`);
        }
      }
    }
  }
  if (next.dependencies) {
    next.dependencies = deps;
  }
  for (const name of WEBPACK_TOOLING) {
    if (name in peers) {
      note(
        true,
        `package.json peerDependencies: drop "${name}" (build tooling is never a peer; the .rspack toolchain lives in devDependencies)`
      );
      delete peers[name];
    }
  }
  next.peerDependencies = peers;

  // -- package.json: scripts -------------------------------------------------
  const scripts = next.scripts ?? {};
  if (scripts.dev !== CONTRACT_DEV_SCRIPT) {
    // The CLI template's dev script named a config the template never shipped;
    // a plugin that has the file (one from the OHIF repo, say) gets no such reason.
    const brokenDev =
      typeof scripts.dev === 'string' &&
      scripts.dev.includes('.webpack/webpack.dev.js') &&
      !fs.existsSync(path.join(targetDir, '.webpack', 'webpack.dev.js'));
    note(
      true,
      `package.json scripts.dev: -> "${CONTRACT_DEV_SCRIPT}" (the contract build in watch mode, so dev writes the same ${CONTRACT_UMD} the viewer loads${
        brokenDev
          ? '; the CLI-era script pointed at .webpack/webpack.dev.js, a file the CLI template never shipped — it was broken from day one'
          : ''
      })`
    );
    scripts.dev = CONTRACT_DEV_SCRIPT;
  } else {
    note(false, 'package.json scripts.dev already the .rspack watch build');
  }
  if (scripts.build !== CONTRACT_BUILD_SCRIPT) {
    note(true, `package.json scripts.build: -> "${CONTRACT_BUILD_SCRIPT}"`);
    scripts.build = CONTRACT_BUILD_SCRIPT;
  } else {
    note(false, 'package.json scripts.build already the .rspack production build');
  }
  if (scripts['build:package'] !== 'pnpm run build') {
    note(true, 'package.json scripts["build:package"]: -> "pnpm run build"');
    scripts['build:package'] = 'pnpm run build';
  }
  // The CLI templates added an alias for dev (dev:my-extension in extensions,
  // dev:cornerstone in modes). The create-ohif templates have none and nothing
  // calls them, so drop them while they are still the unchanged alias.
  for (const alias of ['dev:my-extension', 'dev:cornerstone']) {
    if (typeof scripts[alias] === 'string' && /^(yarn|pnpm) run dev$/.test(scripts[alias])) {
      note(true, `package.json scripts["${alias}"]: drop (the CLI template's alias for dev; nothing calls it)`);
      delete scripts[alias];
    }
  }
  // The package now uses pnpm, so any remaining yarn call becomes pnpm run.
  // The `yarn <name>` shorthand is only rewritten when <name> is one of the
  // package's own scripts, so yarn commands like `yarn install` are left alone.
  for (const [name, command] of Object.entries(scripts)) {
    const match = typeof command === 'string' && command.match(/^yarn(?: run)? ([\w:.-]+)(.*)$/);
    if (match && (command.startsWith('yarn run ') || match[1] in scripts)) {
      const rewritten = `pnpm run ${match[1]}${match[2]}`;
      note(true, `package.json scripts["${name}"]: "${command}" -> "${rewritten}"`);
      scripts[name] = rewritten;
    }
  }
  // Any yarn call still left (a yarn command such as `yarn install`, or yarn
  // later in a command) has no safe automatic translation, so flag it.
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command === 'string' && /(^|[\s&;|])yarn(\s|$)/.test(command)) {
      flags.push(
        `package.json scripts["${name}"] still calls yarn ("${command}") — this package now uses pnpm; translate it by hand`
      );
    }
  }
  // A test script that runs jest without jest installed can only fail. Flag it
  // rather than delete it: the author may want tests (create-ohif scaffolds use
  // vitest). In-tree, the checkout's root installs jest and runs every
  // plugin's test:unit:ci, as it does for its own plugins' identical scripts.
  const declaresJest = 'jest' in (next.dependencies ?? {}) || 'jest' in (next.devDependencies ?? {});
  if (!declaresJest && !inTree) {
    for (const [name, command] of Object.entries(scripts)) {
      if (typeof command === 'string' && /(^|[\s&;|])jest(\s|$)/.test(command)) {
        flags.push(
          `package.json scripts["${name}"] runs jest, which isn't a dependency — remove it, or set up tests with vitest as a new create-ohif scaffold does`
        );
      }
    }
  }
  next.scripts = scripts;

  // -- package.json: devDependencies -----------------------------------------
  // In-tree, the checkout's hoisted install provides the build toolchain
  // (every in-tree OHIF plugin declares only cross-env), so migrate adds none
  // of it and removes the copies a plugin declares, which would install a
  // second toolchain inside the plugin folder.
  const toolchain = Object.entries(MIGRATE_DEV_DEPS[kind]).filter(
    ([name]) => !inTree || name === 'cross-env'
  );
  const addedDevDeps = [];
  const pinnedDevDeps = [];
  for (const [name, range] of toolchain) {
    if (!(name in devDeps)) {
      devDeps[name] = range;
      addedDevDeps.push(`${name}@${range}`);
    } else if (!EXACT_VERSION.test(devDeps[name])) {
      // A ranged entry for a package migrate pins: replace it with the pin. An
      // exact version the author chose is left alone.
      pinnedDevDeps.push(`${name} ${devDeps[name]} -> ${range}`);
      devDeps[name] = range;
    }
  }
  if (pinnedDevDeps.length > 0) {
    note(
      true,
      `package.json devDependencies: pin to exact versions (${pinnedDevDeps.join(', ')}) — OHIF uses exact versions outside peerDependencies`
    );
  }
  if (addedDevDeps.length > 0) {
    note(
      true,
      `package.json devDependencies: add .rspack toolchain (${addedDevDeps.join(', ')})`
    );
  } else {
    note(false, 'package.json devDependencies already carry the .rspack toolchain');
  }
  const removedDevDeps = WEBPACK_TOOLING.filter(name => name in devDeps);
  if (removedDevDeps.length > 0) {
    for (const name of removedDevDeps) {
      delete devDeps[name];
    }
    note(
      true,
      `package.json devDependencies: remove webpack-5 toolchain (${removedDevDeps.join(', ')}) — superseded by .rspack/`
    );
  }
  const rootToolchain = inTree
    ? Object.keys(MIGRATE_DEV_DEPS[kind]).filter(name => name !== 'cross-env' && name in devDeps)
    : [];
  if (rootToolchain.length > 0) {
    for (const name of rootToolchain) {
      delete devDeps[name];
    }
    note(
      true,
      `package.json devDependencies: remove ${rootToolchain.join(', ')} (the checkout's root install provides the build toolchain; a copy here would install a second one inside the plugin folder)`
    );
  }
  next.devDependencies = devDeps;

  // The CLI templates listed eslint, babel-eslint and dotenv, but nothing in
  // them ran those. When nothing in the package does either, say to remove
  // them instead of asking for a pin.
  const scriptsMention = pattern =>
    Object.values(scripts).some(command => typeof command === 'string' && pattern.test(command));
  const rootFiles = fs.readdirSync(targetDir);
  const eslintUsed =
    scriptsMention(/(^|[\s&;|])eslint(\s|$)/) ||
    'eslintConfig' in next ||
    rootFiles.some(name => /^\.eslintrc(\..+)?$|^eslint\.config\.[cm]?[jt]s$/.test(name));
  const dotenvUsed = scriptsMention(/\bdotenv\b/) || sourceMentions(targetDir, /\bdotenv\b/);
  const unusedTools = [
    ...(eslintUsed ? [] : ['eslint', 'babel-eslint']),
    ...(dotenvUsed ? [] : ['dotenv']),
  ];
  for (const section of ['dependencies', 'devDependencies']) {
    const unused = unusedTools.filter(name => name in (next[section] ?? {}));
    if (unused.length > 0) {
      const [verb, them] = unused.length === 1 ? ["isn't", 'it'] : ["aren't", 'them'];
      flags.push(
        `package.json ${section}: ${unused.join(', ')} ${verb} used by any script, config or source file — remove ${them} (or pin ${them} if you do use ${them})`
      );
    }
  }

  // Ranges migrate has no pin for: flag them by name rather than resolve a
  // version against the registry. Babel packages the Babel flag below names
  // (in-tree, only devDependencies: a plugin there keeps @babel/runtime, as
  // the checkout's plugins do) and the unused tools above are skipped because
  // the report already says to remove them.
  const babelFlagged = (section, name) =>
    isBabelPackage(name) && (!inTree || section === 'devDependencies');
  for (const section of ['dependencies', 'devDependencies']) {
    const ranged = Object.entries(next[section] ?? {})
      .filter(([name]) => !babelFlagged(section, name) && !unusedTools.includes(name))
      .filter(([name]) => !sharedFlagged.has(`${section}:${name}`))
      .filter(([, spec]) => !EXACT_VERSION.test(spec))
      .filter(([, spec]) => !spec.startsWith('workspace:'))
      .map(([name, spec]) => `${name}@${spec}`);
    if (ranged.length > 0) {
      flags.push(
        `package.json ${section} not pinned to exact versions: ${ranged.join(', ')} — OHIF uses exact versions outside peerDependencies; pin them by hand`
      );
    }
  }

  // packageManager: dropped in-tree, where the checkout's root pins pnpm (as
  // inTreeTransformPass does). Otherwise flagged, never written: migrate can't
  // tell whether the package is its own project or sits inside some other repo
  // that already pins pnpm. The version to suggest comes from the workspace
  // template, which declares it.
  const templatePackageManager = JSON.parse(
    readTemplateFile('workspace', 'package.json')
  ).packageManager;
  if (inTree) {
    if (next.packageManager) {
      note(
        true,
        `package.json packageManager: drop "${next.packageManager}" (the checkout's root package.json pins pnpm)`
      );
      delete next.packageManager;
    }
  } else if (!next.packageManager) {
    flags.push(
      `package.json has no "packageManager" — the pnpm settings above assume ${templatePackageManager}; add "packageManager": "${templatePackageManager}" unless a parent repo already pins pnpm`
    );
  } else if (next.packageManager !== templatePackageManager) {
    flags.push(
      `package.json "packageManager" is "${next.packageManager}" — the pnpm settings above assume ${templatePackageManager}; check that your package manager reads them`
    );
  }

  // -- build config: .webpack/ -> .rspack/ -----------------------------------
  const webpackDir = path.join(targetDir, '.webpack');
  const rspackDir = path.join(targetDir, '.rspack');
  const templateEntry = kind === 'extension' ? '../src/index.tsx' : '../src/index.ts';
  let rspackConfig = readTemplateFile(kind, '_rspack/rspack.prod.js');
  let entryNote = '';
  if (entry !== null && `../${entry}` !== templateEntry) {
    rspackConfig = rspackConfig.replace(`'${templateEntry}'`, `'../${entry}'`);
    entryNote = `; entry adapted to ../${entry}`;
  }
  const pluginExternals = readTemplateFile(kind, '_rspack/pluginExternals.js');
  const rspackUpToDate = [
    ['rspack.prod.js', rspackConfig],
    ['pluginExternals.js', pluginExternals],
  ].every(([name, content]) => {
    const existing = path.join(rspackDir, name);
    return fs.existsSync(existing) && fs.readFileSync(existing, 'utf8') === content;
  });
  if (rspackUpToDate) {
    note(false, '.rspack/rspack.prod.js + .rspack/pluginExternals.js already match the current template');
  } else {
    note(
      true,
      `write .rspack/rspack.prod.js + .rspack/pluginExternals.js (current template's Contract v1 build config with vendored pluginExternals${entryNote})`
    );
    fileOps.push(() => {
      fs.mkdirSync(rspackDir, { recursive: true });
      fs.writeFileSync(path.join(rspackDir, 'rspack.prod.js'), rspackConfig);
      fs.writeFileSync(path.join(rspackDir, 'pluginExternals.js'), pluginExternals);
    });
  }
  if (fs.existsSync(webpackDir)) {
    const recognized = [];
    for (const name of fs.readdirSync(webpackDir)) {
      if (name === 'webpack.prod.js' || name === 'webpack.dev.js') {
        recognized.push(name);
      } else {
        flags.push(
          `.webpack/${name} is unrecognized custom build config — left in place; port any custom settings into .rspack/rspack.prod.js by hand`
        );
      }
    }
    if (recognized.length > 0) {
      // The CLI template's webpack.prod.js declared output.library twice; say
      // so only for a config that does.
      const libraryTwice =
        recognized.includes('webpack.prod.js') &&
        (fs.readFileSync(path.join(webpackDir, 'webpack.prod.js'), 'utf8').match(/\blibrary\s*:/g) ?? [])
          .length >= 2;
      note(
        true,
        `remove webpack-5 config ${recognized.map(name => `.webpack/${name}`).join(', ')} (replaced by .rspack/, the plugin contract's build: ${CONTRACT_UMD}, window[name] set to the ${kind}, and the host's externals${
          libraryTwice
            ? "; the old config's output.library was declared twice, so it never reliably emitted the documented UMD"
            : ''
        })`
      );
      fileOps.push(() => {
        for (const name of recognized) {
          fs.rmSync(path.join(webpackDir, name), { force: true });
        }
        if (fs.readdirSync(webpackDir).length === 0) {
          fs.rmdirSync(webpackDir);
        }
      });
    }
  }
  for (const name of [
    'webpack.config.js',
    'vite.config.js',
    'vite.config.ts',
    'vite.config.mjs',
    'rollup.config.js',
    'rollup.config.mjs',
  ]) {
    if (fs.existsSync(path.join(targetDir, name))) {
      flags.push(
        `${name} is unrecognized custom build config — left in place; the contract build is .rspack/rspack.prod.js`
      );
    }
  }
  const babelConfigPath = path.join(targetDir, 'babel.config.js');
  const hasBabelConfig = fs.existsSync(babelConfigPath);
  const babelPackages = [
    ...new Set(
      ['dependencies', 'devDependencies'].flatMap(section =>
        Object.keys(next[section] ?? {}).filter(name => babelFlagged(section, name))
      )
    ),
  ];
  // Listed as one @babel/* entry: CLI-era packages have a dozen of them.
  const named = [
    ...(babelPackages.some(name => name.startsWith('@babel/')) ? ['@babel/*'] : []),
    ...babelPackages.filter(name => !name.startsWith('@babel/')),
  ];
  if (inTree) {
    // In-tree, Babel is still in use: jest compiles each plugin's tests with
    // babel-jest, which reads the plugin's own babel.config.js, and every
    // checkout plugin's is a one-line re-export of the root's. The root
    // install provides the Babel packages.
    if (
      hasBabelConfig &&
      !/require\(\s*['"]\.\.\/\.\.\/babel\.config(\.js)?['"]\s*\)/.test(
        fs.readFileSync(babelConfigPath, 'utf8')
      )
    ) {
      flags.push(
        "babel.config.js: replace it with module.exports = require('../../babel.config.js');, as the checkout's plugins do, so jest compiles this plugin's tests with the checkout's Babel setup — check first that the checkout's config covers anything yours adds"
      );
    }
    if (named.length > 0) {
      flags.push(
        `package.json devDependencies: the Babel packages (${named.join(', ')}) are provided by the checkout's root install — remove them; a copy here can install a second Babel inside the plugin folder`
      );
    }
  } else if (hasBabelConfig || babelPackages.length > 0) {
    const what = [
      ...(hasBabelConfig ? ['babel.config.js'] : []),
      ...(named.length > 0 ? [`the Babel packages (${named.join(', ')})`] : []),
    ].join(' and ');
    flags.push(
      `${what} ${hasBabelConfig && named.length === 0 ? 'is' : 'are'} no longer used — the .rspack build compiles TS/JSX with builtin:swc-loader; remove ${hasBabelConfig && named.length === 0 ? 'it' : 'them'} when convenient`
    );
  }

  // -- leftovers: other package managers' lockfiles, the CLI build output -----
  // pnpm ignores these lockfiles and writes pnpm-lock.yaml, so leaving them
  // means two lockfiles that disagree. (bun.lock / bun.lockb date from OHIF
  // 3.10–3.12, which kept a bun lockfile alongside yarn.lock.)
  const staleLockfiles = ['yarn.lock', 'package-lock.json', 'bun.lock', 'bun.lockb'].filter(name =>
    fs.existsSync(path.join(targetDir, name))
  );
  if (staleLockfiles.length > 0) {
    note(
      true,
      `remove ${staleLockfiles.join(', ')} (this package now uses pnpm, which writes pnpm-lock.yaml)`
    );
    fileOps.push(() => {
      for (const name of staleLockfiles) {
        fs.rmSync(path.join(targetDir, name), { force: true });
      }
    });
  }
  // The CLI built to dist/umd/<package name>/. Nothing reads it any more (main
  // now points at dist/index.umd.js), and because files includes dist it would
  // ship in a published package. Only that folder is removed, along with any
  // folders it leaves empty up to and including dist/ itself: an empty dist/
  // makes a viewer that directory-links the plugin report "unable to locate
  // dist/**/* glob". Anything else in dist/ is flagged and left in place,
  // except the .rspack build's own output, so a re-run after pnpm build stays
  // quiet.
  const distDir = path.join(targetDir, 'dist');
  if (fs.existsSync(distDir)) {
    const umdDir = path.join(distDir, 'umd');
    const cliOutputDir = path.join(umdDir, ...pkg.name.split('/'));
    const cliOutputRel = path.relative(targetDir, cliOutputDir).split(path.sep).join('/');
    const buildOutputs = new Set(['index.umd.js', 'index.umd.js.map', 'index.css', 'index.css.map']);
    const others = listFiles(distDir).filter(
      file =>
        !file.startsWith(cliOutputDir + path.sep) &&
        !(path.dirname(file) === distDir && buildOutputs.has(path.basename(file)))
    );
    const removeIfEmpty = dir => {
      if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir);
      }
    };
    if (fs.existsSync(cliOutputDir)) {
      note(
        true,
        `remove ${cliOutputRel}/ (the CLI-era build output; the .rspack build writes dist/index.umd.js)`
      );
      fileOps.push(() => {
        fs.rmSync(cliOutputDir, { recursive: true, force: true });
        // Remove the now-empty scope folder (for @scope/name), dist/umd/ and dist/.
        for (let dir = path.dirname(cliOutputDir); dir.startsWith(distDir); dir = path.dirname(dir)) {
          removeIfEmpty(dir);
        }
      });
    } else if (listFiles(distDir).length === 0) {
      note(true, 'remove the empty dist/ (a viewer that directory-links the plugin trips over it)');
      fileOps.push(() => {
        fs.rmSync(distDir, { recursive: true, force: true });
      });
    }
    if (others.length > 0) {
      const shown = others
        .slice(0, 3)
        .map(file => path.relative(targetDir, file).split(path.sep).join('/'));
      flags.push(
        `dist/ holds ${others.length} file(s) besides the .rspack build output (${shown.join(', ')}${others.length > 3 ? ', …' : ''}) — left in place. Everything in dist/ ships in the published package (package.json "files" lists dist), so delete these if they are stale`
      );
    }
  }

  // -- companion files: .npmrc / AGENTS.md / tailwind.config.js --------------
  if (!inTree) {
    const npmrcPath = path.join(targetDir, '.npmrc');
    const npmrcHasLine =
      fs.existsSync(npmrcPath) &&
      fs
        .readFileSync(npmrcPath, 'utf8')
        .split('\n')
        .some(line => line.trim() === 'auto-install-peers=false');
    if (!npmrcHasLine) {
      note(
        true,
        'add .npmrc with auto-install-peers=false (pnpm must not auto-install the host-provided peers)'
      );
      fileOps.push(() => {
        const existing = fs.existsSync(npmrcPath) ? fs.readFileSync(npmrcPath, 'utf8') : '';
        const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
        fs.writeFileSync(npmrcPath, `${prefix}auto-install-peers=false\n`);
      });
    } else {
      note(false, '.npmrc already sets auto-install-peers=false');
    }
    // pnpm 12 ignores project settings in .npmrc, so the peer guard must also live
    // in pnpm-workspace.yaml. No file (the usual CLI-era case): write the current
    // template's, which also carries its allowBuilds approvals. A file without the
    // setting: append autoInstallPeers only, leaving the author's other settings
    // alone. Already set: nothing to do.
    const workspacePath = path.join(targetDir, 'pnpm-workspace.yaml');
    if (!fs.existsSync(workspacePath)) {
      note(
        true,
        'add pnpm-workspace.yaml with autoInstallPeers: false + allowBuilds (pnpm 12 reads peer settings only from here)'
      );
      fileOps.push(() =>
        fs.writeFileSync(workspacePath, readTemplateFile(kind, 'pnpm-workspace.yaml'))
      );
    } else if (!/^autoInstallPeers:\s*false\s*$/m.test(fs.readFileSync(workspacePath, 'utf8'))) {
      note(
        true,
        'pnpm-workspace.yaml: add autoInstallPeers: false (pnpm 12 reads peer settings only from here)'
      );
      fileOps.push(() => {
        const existing = fs.readFileSync(workspacePath, 'utf8');
        const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
        fs.writeFileSync(workspacePath, `${prefix}autoInstallPeers: false\n`);
      });
    } else {
      note(false, 'pnpm-workspace.yaml already sets autoInstallPeers: false');
    }
  } else {
    // In-tree, the checkout root's .npmrc and pnpm-workspace.yaml govern. A
    // nested pnpm-workspace.yaml makes pnpm treat this folder as its own
    // workspace when a command runs inside it, so workspace:* peers stop
    // resolving. Both are removed, as inTreeTransformPass does; settings beyond
    // the template's own are named so none is lost silently.
    for (const [file, templateFile] of [
      ['.npmrc', '_npmrc'],
      ['pnpm-workspace.yaml', 'pnpm-workspace.yaml'],
    ]) {
      const filePath = path.join(targetDir, file);
      if (!fs.existsSync(filePath)) {
        note(false, `no nested ${file} (the checkout root's applies)`);
        continue;
      }
      const templateLines = settingLines(readTemplateFile(kind, templateFile));
      const extras = settingLines(fs.readFileSync(filePath, 'utf8')).filter(
        line => !templateLines.includes(line)
      );
      const why =
        file === 'pnpm-workspace.yaml'
          ? 'a nested copy makes pnpm treat this folder as its own workspace, so workspace:* peers stop resolving'
          : "the checkout root's applies";
      note(
        true,
        `remove ${file} (${why})` +
          (extras.length > 0
            ? ` — it also set ${extras.map(line => `"${line}"`).join(', ')}; move any you still need to the checkout's root ${file}`
            : '')
      );
      fileOps.push(() => fs.rmSync(filePath));
    }
  }
  const agentsPath = path.join(targetDir, 'AGENTS.md');
  if (!fs.existsSync(agentsPath)) {
    note(true, 'add AGENTS.md (agent-facing contract summary from the current template)');
    const agents = readTemplateFile(kind, 'AGENTS.md').replaceAll('{{name}}', pkg.name);
    if (agents.includes('{{')) {
      throw new Error('Internal error: unsubstituted template token left in migrated AGENTS.md');
    }
    fileOps.push(() => fs.writeFileSync(agentsPath, agents));
  } else {
    note(false, 'AGENTS.md already present (left untouched)');
  }
  if (kind === 'extension') {
    const tailwindPath = path.join(targetDir, 'tailwind.config.js');
    if (!fs.existsSync(tailwindPath)) {
      note(
        true,
        'add tailwind.config.js (the .rspack CSS pipeline compiles self-contained CSS; preflight off)'
      );
      const tailwind = readTemplateFile(kind, 'tailwind.config.js');
      fileOps.push(() => fs.writeFileSync(tailwindPath, tailwind));
    } else {
      note(false, 'tailwind.config.js already present (left untouched)');
    }
  }

  // -- flag-only source scan --------------------------------------------------
  scanSourceImports(targetDir, flags);
  scanRemovedApis(targetDir, flags);

  // -- apply -------------------------------------------------------------------
  const pkgChanged = JSON.stringify(next) !== JSON.stringify(pkg);
  if (!dryRun) {
    if (pkgChanged) {
      fs.writeFileSync(pkgPath, JSON.stringify(next, null, 2) + '\n');
    }
    for (const op of fileOps) {
      op();
    }
  }

  // -- report -------------------------------------------------------------------
  const rewriteCount = changes.filter(line => line.startsWith('[rewrite]')).length;
  const lines = [
    `create-ohif migrate: ${targetDir} (detected: ${kind} "${pkg.name}"${inTree ? `, inside the OHIF checkout at ${checkoutRoot}` : ''})`,
    dryRun
      ? 'Mode: dry-run — no files were changed. This report is the migration checklist; re-run without --dry-run to apply the [rewrite] items.'
      : 'Mode: applied.',
    '',
    'Automated rewrites:',
    ...changes.map(line => `  ${line}`),
    '',
    'Manual follow-ups (flag-only, never rewritten automatically):',
    ...(flags.length > 0 ? flags.map(line => `  [flag]    ${line}`) : ['  (none)']),
    '',
    dryRun
      ? `${rewriteCount} rewrite(s) pending, ${flags.length} manual follow-up(s).`
      : `${rewriteCount} rewrite(s) applied, ${flags.length} manual follow-up(s). Next: ${inTree ? 'pnpm run install:update-lockfile at the checkout root, then pnpm build here' : 'pnpm install && pnpm build'}.`,
    ...(versionRewrites.size > 0
      ? [
          '',
          `Note: the versions of ${[...versionRewrites].join(', ')} ${dryRun ? 'will be' : 'were'} set to the host's. If your code was written for an older major version of any of them, check that package's breaking changes; the [rewrite] lines above show the old and new ranges.`,
        ]
      : []),
  ];
  console.log(lines.join('\n'));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        template: { type: 'string', short: 't' },
        scope: { type: 'string' },
        modules: { type: 'string' },
        'in-tree': { type: 'boolean' },
        dir: { type: 'string' },
        yes: { type: 'boolean', short: 'y' },
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean' },
        version: { type: 'boolean' },
      },
    });
  } catch (error) {
    fail(`${error.message}\n\n${USAGE}`);
  }
  const { values, positionals } = parsed;

  if (values.version) {
    console.log(selfVersion);
    return;
  }
  if (values.help) {
    console.log(USAGE);
    return;
  }

  // migrate subcommand: handled before the scaffold flow.
  if (positionals[0] === 'migrate') {
    if (positionals.length !== 2) {
      fail(`Usage: create-ohif migrate <path> [--dry-run]`);
    }
    await runMigrate(positionals[1], values['dry-run'] === true);
    return;
  }
  if (values['dry-run']) {
    fail('--dry-run is only valid with the migrate subcommand');
  }

  if (positionals.length > 1) {
    fail(`Unexpected extra arguments: ${positionals.slice(1).join(' ')}\n\n${USAGE}`);
  }
  if (values.scope !== undefined && !SCOPE_RE.test(values.scope)) {
    fail(`Invalid --scope "${values.scope}": must look like @my-scope`);
  }
  if (values.template !== undefined && !TEMPLATES.includes(values.template)) {
    fail(`Unknown template "${values.template}". Allowed: ${TEMPLATES.join(', ')}`);
  }

  // Non-TTY stdin implies --yes semantics (agents/CI use flags).
  const nonInteractive = values.yes === true || !process.stdin.isTTY;

  let name = positionals[0];
  let template = values.template;
  let modules = values.modules !== undefined ? parseModulesCsv(values.modules) : undefined;
  let description;
  let inTree = values['in-tree'] === true;
  let prompts = null;

  if (nonInteractive) {
    if (!name || !template) {
      fail(`Missing required arguments: <name> and --template are required with --yes.\n\n${USAGE}`);
    }
  } else {
    prompts = await loadPrompts();
    prompts.intro(`create-ohif ${selfVersion}`);
    const ask = async promise => {
      const answer = await promise;
      if (prompts.isCancel(answer)) {
        prompts.cancel('Cancelled');
        process.exit(1);
      }
      return answer;
    };

    if (!template) {
      template = await ask(
        prompts.select({
          message: 'What are you building?',
          initialValue: 'workspace',
          options: [
            {
              value: 'workspace',
              label: 'Workspace',
              hint: 'your own repo of extensions/modes + config (default for teams)',
            },
            { value: 'extension', label: 'Extension', hint: 'a single OHIF extension package' },
            { value: 'mode', label: 'Mode', hint: 'a single OHIF mode (workflow) package' },
            {
              value: 'deployment',
              label: 'Deployment',
              hint: 'config only: app-config.js + docker-compose',
            },
          ],
        })
      );
    }
    if (!name) {
      name = await ask(
        prompts.text({
          message: 'Package name',
          placeholder: template === 'workspace' ? 'my-ohif-workspace' : `my-ohif-${template}`,
          validate: value => {
            const candidate =
              values.scope && value && !value.startsWith('@') ? `${values.scope}/${value}` : value;
            if (!candidate || !NAME_RE.test(candidate)) {
              return 'Invalid npm package name (lowercase, may be @scope/name)';
            }
          },
        })
      );
    }
    if (template === 'extension' && modules === undefined) {
      modules = await ask(
        prompts.multiselect({
          message: 'Which module types should the extension provide?',
          options: MODULE_KEYS.map(key => ({ value: key, label: key, hint: MODULES[key].hint })),
          initialValues: ['viewport'],
          required: false,
        })
      );
    }
    description = await ask(
      prompts.text({
        message: 'Description',
        placeholder: `OHIF ${template}`,
        defaultValue: `OHIF ${template}`,
      })
    );
    if (
      !inTree &&
      (template === 'extension' || template === 'mode') &&
      values.dir === undefined &&
      findWorkspaceRoot(process.cwd()) === null
    ) {
      const checkoutRoot = findCheckoutRoot(process.cwd());
      if (checkoutRoot) {
        const section = template === 'extension' ? 'extensions' : 'modes';
        inTree = await ask(
          prompts.confirm({
            message: `Scaffold in-tree into ${path.join(checkoutRoot, section)}/?`,
          })
        );
      }
    }
  }

  // Shared validation (flags and prompt answers go through the same gate).
  if (values.scope && !name.startsWith('@')) {
    name = `${values.scope}/${name}`;
  }
  if (!NAME_RE.test(name)) {
    fail(`Invalid package name "${name}" (lowercase npm name, may be @scope/name)`);
  }
  if (modules !== undefined && template !== 'extension') {
    fail(
      template === 'mode'
        ? 'modes have no module selection (--modules is extension-only)'
        : '--modules is only valid with --template extension'
    );
  }
  if (template === 'extension' && modules === undefined) {
    modules = ['viewport'];
  }
  if (inTree && template !== 'extension' && template !== 'mode') {
    fail(`--in-tree only applies to extension and mode templates, not "${template}"`);
  }
  if (description === undefined) {
    description = `OHIF ${template}`;
  }

  const dirName = name.includes('/') ? name.split('/')[1] : name;
  const pluginSection = template === 'extension' ? 'extensions' : 'modes';

  // Resolve the target directory and scaffold context.
  let context = 'standalone';
  let checkoutRoot = null;
  let workspaceRoot = null;
  let targetDir;
  if (inTree) {
    checkoutRoot = findCheckoutRoot(process.cwd());
    if (!checkoutRoot) {
      fail(
        'not inside an OHIF checkout (pnpm-workspace.yaml + platform/app/pluginConfig.json not found in any ancestor)'
      );
    }
    context = 'in-tree';
    targetDir = path.join(checkoutRoot, pluginSection, dirName);
  } else if (
    (template === 'extension' || template === 'mode') &&
    values.dir === undefined &&
    (workspaceRoot = findWorkspaceRoot(process.cwd())) !== null
  ) {
    context = 'workspace';
    targetDir = path.join(workspaceRoot, pluginSection, dirName);
  } else {
    targetDir = path.join(path.resolve(values.dir ?? '.'), dirName);
    // --dir (or the current folder) only says where the folder goes. An
    // extension or mode whose folder lands in a workspace's or an OHIF
    // checkout's extensions/ or modes/ is set up for that place, exactly as if
    // it had been scaffolded there without --dir (workspace) or with --in-tree
    // (checkout). The other section is refused: a fresh mode belongs in modes/.
    if (template === 'extension' || template === 'mode') {
      const parentDir = path.dirname(targetDir);
      const dirWorkspace = rootHoldingPlugin(targetDir, findWorkspaceRoot);
      const dirCheckout =
        dirWorkspace === null ? rootHoldingPlugin(targetDir, findCheckoutRoot) : null;
      const root = dirWorkspace ?? dirCheckout;
      if (root !== null && path.relative(path.join(root, pluginSection), parentDir) !== '') {
        fail(
          `${relativeOrAbsolute(parentDir)} is not the ${pluginSection}/ folder of the ${dirWorkspace ? 'workspace' : 'OHIF checkout'} at ${root}: ${template === 'extension' ? 'an extension' : 'a mode'} belongs in ${path.join(root, pluginSection)}`
        );
      }
      if (dirWorkspace !== null) {
        context = 'workspace';
        workspaceRoot = dirWorkspace;
      } else if (dirCheckout !== null) {
        context = 'in-tree';
        checkoutRoot = dirCheckout;
        console.log(
          `${relativeOrAbsolute(parentDir)} is the ${pluginSection}/ folder of the OHIF checkout at ${dirCheckout}; scaffolding in-tree, as with --in-tree.`
        );
      }
    }
  }

  if (fs.existsSync(targetDir)) {
    fail(`Target directory already exists: ${targetDir}`);
  }

  const templateDir = fileURLToPath(new URL(`../templates/${template}/`, import.meta.url));
  if (!fs.existsSync(templateDir)) {
    fail(`Template "${template}" is not available in this create-ohif build (missing ${templateDir})`);
  }

  // Copy engine.
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  fs.cpSync(templateDir, targetDir, { recursive: true });
  renamePass(targetDir);
  substitutePass(targetDir, {
    name,
    dirName,
    ohifVersion: selfVersion,
    peerRange: context === 'in-tree' ? 'workspace:*' : hostPeerRange(selfVersion),
    // coreVersionRange guidance always uses the peer range shape: a raw caret
    // (^<manifest version>) would exclude the current host, whose injected
    // VERSION_NUMBER (version.txt) lags the manifest version.
    coreRange: hostPeerRange(selfVersion),
    // JSON-escaped so free-text answers cannot break package.json.
    description: JSON.stringify(description).slice(1, -1),
  });
  if (template === 'extension') {
    pruneModulesPass(targetDir, modules);
  }
  if (context === 'in-tree') {
    inTreeTransformPass(targetDir, checkoutRoot);
  }
  assertNoTokensPass(targetDir);
  if (context === 'workspace') {
    appendToWorkspaceManifest(workspaceRoot, name, `${pluginSection}/${dirName}`);
  }

  if (prompts) {
    prompts.outro(`Scaffolded ${name}`);
  }
  printSummary({ context, template, name, dirName, targetDir, checkoutRoot });
}

main().catch(error => {
  fail(error && error.stack ? error.stack : String(error));
});
