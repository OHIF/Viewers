const path = require('path');

// Shared module-resolution rules (alias + module search paths) used by BOTH
// build pipelines so they cannot drift apart:
//   - the rsbuild build (app dev:fast + production): rsbuild.config.ts
//   - the raw-rspack per-package UMD builds: every rspack.prod.js /
//     rspack.dev.js that merges rspack.base.js
//
// Plugin aliases (writePluginImportsFile.getPluginResolveAliases) are NOT
// included here: they depend on pluginConfig.json and are merged in separately
// by each config.
//
// All paths are anchored to this file's location (the repo-root `.rspack/`
// directory), so the values are identical regardless of which package's build
// is doing the resolving.

const REPO_ROOT = path.resolve(__dirname, '..');

// Singleton (dedupe) aliases: force every compiled module — including
// out-of-tree `directory` plugins that may carry their own node_modules —
// to resolve these packages to the host's single copy. Trailing `$` = exact
// match on the bare specifier, so subpath imports (e.g. @ohif/ui-next/lib/x)
// still resolve through normal walk-up and honor each package's `exports`.
//
// The set covers every package the host shares with runtime plugins
// (hostSharedPackages in ./pluginExternals.js) except @ohif/extension-default
// and @ohif/extension-cornerstone, which their pluginConfig.json entries
// alias; scripts/ohif-plugin.test.mjs checks that.
//
// react / react-dom / @cornerstonejs/* / react-router(-dom) / i18next /
// react-i18next: real directories in the repo-root node_modules (pnpm
// node-linker=hoisted, see .npmrc). A cs3d:link'ed local build replaces the
// @cornerstonejs ones with symlinks; resolve.symlinks:true follows them.
// React Router and i18next are here for the same reason as React: the
// Router context and the i18next instance must be the host's, or a plugin
// sees no Router and untranslated keys.
//
// @ohif/core / @ohif/ui-next intentionally point at the WORKSPACE SOURCE
// packages, NOT node_modules: the hoisted linker never places workspace
// packages in the root node_modules (they are symlinked per-consumer), and
// the source dir keeps module:"src/index.ts" dev-mode resolution working.
//
// Known residual: the exact-match `react-dom$` does not cover
// `react-dom/client` subpath imports, so a plugin-local react-dom copy
// imported via subpath can still duplicate. Don't try to close it with
// subpath aliases ('react-dom/client$', …); it's mitigated by the plugin
// template's `autoInstallPeers: false` and the plugin doctor, which warns
// when a subpath import in a directory plugin's src/ reaches its own copy.
const dedupeAlias = {
  react$: path.join(REPO_ROOT, 'node_modules', 'react'),
  'react-dom$': path.join(REPO_ROOT, 'node_modules', 'react-dom'),
  'react/jsx-runtime$': path.join(REPO_ROOT, 'node_modules', 'react', 'jsx-runtime.js'),
  '@ohif/core$': path.join(REPO_ROOT, 'platform', 'core'),
  '@ohif/ui-next$': path.join(REPO_ROOT, 'platform', 'ui-next'),
  '@cornerstonejs/core$': path.join(REPO_ROOT, 'node_modules', '@cornerstonejs', 'core'),
  '@cornerstonejs/tools$': path.join(REPO_ROOT, 'node_modules', '@cornerstonejs', 'tools'),
  '@cornerstonejs/utils$': path.join(REPO_ROOT, 'node_modules', '@cornerstonejs', 'utils'),
  '@cornerstonejs/metadata$': path.join(REPO_ROOT, 'node_modules', '@cornerstonejs', 'metadata'),
  'react-router$': path.join(REPO_ROOT, 'node_modules', 'react-router'),
  'react-router-dom$': path.join(REPO_ROOT, 'node_modules', 'react-router-dom'),
  i18next$: path.join(REPO_ROOT, 'node_modules', 'i18next'),
  'react-i18next$': path.join(REPO_ROOT, 'node_modules', 'react-i18next'),
  // One loglevel for OHIF, Cornerstone3D and dcmjs, also when cs3d:link gives
  // Cornerstone3D its own node_modules.
  loglevel$: path.join(REPO_ROOT, 'node_modules', 'loglevel'),
  // One dcmjs tag registry for OHIF and a linked Cornerstone3D.
  '@dcmjs-org/core$': path.join(REPO_ROOT, 'node_modules', '@dcmjs-org', 'core'),
  // @ohif/i18n, dcmjs and gl-matrix: in a normal install every import of them
  // in the app already resolves to these copies, so these entries change only
  // what a directory plugin with its own copy (or a cs3d:link'ed
  // Cornerstone3D) gets. One @ohif/i18n matters most: a second copy
  // initializes i18next again. The workspace source, as for @ohif/core.
  '@ohif/i18n$': path.join(REPO_ROOT, 'platform', 'i18n'),
  dcmjs$: path.join(REPO_ROOT, 'node_modules', 'dcmjs'),
  'gl-matrix$': path.join(REPO_ROOT, 'node_modules', 'gl-matrix'),
};

const alias = {
  ...dedupeAlias,
  // Some extensions import app-level utilities (e.g. history,
  // preserveQueryParameters) from '@ohif/app'. pnpm's isolated layout does not
  // expose the top-level app package to those extensions, and adding it as a
  // workspace dependency would create an app<->default cycle, so we resolve the
  // bare specifier to the app source here ($ = exact match).
  '@ohif/app$': path.resolve(__dirname, '../platform/app/src/index.js'),
  '@': path.resolve(__dirname, '../platform/app/src'),
  '@components': path.resolve(__dirname, '../platform/app/src/components'),
  '@hooks': path.resolve(__dirname, '../platform/app/src/hooks'),
  '@routes': path.resolve(__dirname, '../platform/app/src/routes'),
  '@state': path.resolve(__dirname, '../platform/app/src/state'),
};

// Directories to search when resolving modules. The leading bare 'node_modules'
// preserves the default importer-relative walk-up, which pnpm's isolated layout
// requires so that transitive deps (e.g. react-remove-scroll -> tslib 2.x)
// resolve to the sibling copy inside .pnpm/<pkg>/node_modules rather than a
// hoisted older version.
const moduleSearchPaths = [
  'node_modules',
  path.resolve(__dirname, '../node_modules'),
  path.resolve(__dirname, '../../../node_modules'),
  path.resolve(__dirname, '../platform/app/node_modules'),
  path.resolve(__dirname, '../platform/ui/node_modules'),
];

// Build the resolve.modules array for a build. `srcDir` is the building
// package's source root; it is appended last (matching the previous inline
// behavior in rspack.base.js). Pass nothing to get just the shared paths.
function getModules(srcDir) {
  return srcDir ? [...moduleSearchPaths, srcDir] : [...moduleSearchPaths];
}

module.exports = { alias, dedupeAlias, moduleSearchPaths, getModules };
