// scripts/verify-tarballs.mjs
//
// Tarball verification harness for the published OHIF SDK packages.
//
// Four jobs:
//   1. Tier check: exactly the SDK set below is publishable. Every other
//      package under extensions/, modes/, platform/ must carry private:true
//      (platform/app excepted -- see note on SKIP_DIRS).
//   2. Published-package check: for every published package, assert the
//      tarball is of this release, names this repository (npm needs that to
//      accept its provenance), and has its workspace: specifiers rewritten.
//      With --tarballs, also assert that @ohif/app holds a built viewer.
//   3. Pack check: for each SDK package, assert the tarball honors the
//      plugin/package contract: dist UMD present, entry-point fields resolve to
//      packed files, the types entries name the declarations of dist/types
//      (scripts/build-declarations.mjs), publishConfig overrides consumed, no
//      react/react-dom bundled.
//   4. Consumer type check: the SDK tarballs, installed into a scratch project,
//      compile the fixture of scripts/sdk-types-fixture with the TypeScript
//      settings of the plugin template, and their declarations hold with
//      skipLibCheck off (scripts/verify-sdk-types.mjs).
//
// The tarballs come from scripts/pack-packages.mjs, which runs `pnpm pack`
// (the same manifest transforms as `pnpm publish`) once per package:
//
//   node scripts/verify-tarballs.mjs                      Pack, then check.
//   node scripts/verify-tarballs.mjs --tarballs <folder>  Check the tarballs of
//                                                         that folder.
//
// The release packs once and passes the folder, so the tarballs checked here
// are the ones that go to npm.
//
// Node built-ins only, except the consumer type check, which takes the
// workspace's TypeScript (node_modules/typescript). Run via
// `pnpm run verify:tarballs` after building the package dists.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { loadTypeScript } from './build-declarations.mjs';

import { packPackages, readPackedPackages } from './pack-packages.mjs';
import { checkSdkConsumerTypes } from './verify-sdk-types.mjs';
import { PUBLISH_DIRS } from './workspace-packages.mjs';

const require = createRequire(import.meta.url);

// The published SDK: the contract surface third-party plugin authors compile
// and run against. Taken from publishedSdkPackages in
// .rspack/pluginExternals.js, next to the hostSharedPackages list that drives
// the externals contract and the runtimeShared window globals.
// platform/app/src/runtimeShared.test.js checks that every published package
// is also shared, so the publish set cannot drift from the window globals. The
// list is named, not derived from hostSharedPackages, so a fork can share a
// package of its own without it being treated as published.
const { publishedSdkPackages: SDK_PUBLISHED } = require('../.rspack/pluginExternals.js');

// Published tooling outside the SDK contract surface (also listed in
// PUBLISH_DIRS in workspace-packages.mjs). create-ohif ships raw .mjs +
// templates with no dist UMD bundle, so it is allowed to be non-private and
// listed in PUBLISH_DIRS but exempt from the SDK tarball assertions.
const PUBLISHED_TOOLING = ['create-ohif'];

// platform/app is the host application, out of the plugin contract.
// @ohif/app is published as the prebuilt viewer (the built dist
// folder), which the SDK tarball checks do not fit, so it is neither packed
// nor required to be private here.
const SKIP_DIRS = new Set(['platform/app']);

const PACKAGE_ROOTS = ['extensions', 'modes', 'platform'];

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';

const failures = [];
function fail(pkgLabel, message) {
  failures.push(`${pkgLabel}: ${message}`);
}

// ---------------------------------------------------------------------------
// Enumerate workspace packages (mirrors publish-package.mjs globs).
// ---------------------------------------------------------------------------
function enumeratePackages() {
  const packages = [];
  for (const root of PACKAGE_ROOTS) {
    const rootDir = path.join(repoRoot, root);
    if (!fs.existsSync(rootDir)) {
      continue;
    }
    for (const entry of fs.readdirSync(rootDir)) {
      const relDir = `${root}/${entry}`;
      const dir = path.join(rootDir, entry);
      const manifestPath = path.join(dir, 'package.json');
      if (!fs.statSync(dir).isDirectory() || !fs.existsSync(manifestPath)) {
        continue;
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      packages.push({ relDir, dir, manifest });
    }
  }
  return packages;
}

// ---------------------------------------------------------------------------
// Tier check: publishable set == SDK_PUBLISHED, everything else private.
// ---------------------------------------------------------------------------
function checkPublishTier(packages) {
  const foundSdk = new Set();
  for (const pkg of packages) {
    if (SKIP_DIRS.has(pkg.relDir)) {
      continue;
    }
    const name = pkg.manifest.name || pkg.relDir;
    const isPrivate = pkg.manifest.private === true;
    if (SDK_PUBLISHED.includes(name)) {
      foundSdk.add(name);
      if (isPrivate) {
        fail(name, `is in the published SDK set but marked private:true (${pkg.relDir})`);
      }
    } else if (PUBLISHED_TOOLING.includes(name)) {
      if (isPrivate) {
        fail(name, `is published tooling but marked private:true (${pkg.relDir})`);
      }
    } else if (!isPrivate) {
      fail(
        name,
        `is publishable but outside the published SDK set; mark it private:true (${pkg.relDir})`
      );
    }
  }
  for (const name of SDK_PUBLISHED) {
    if (!foundSdk.has(name)) {
      fail(name, 'expected published SDK package not found in the workspace');
    }
  }
}

// ---------------------------------------------------------------------------
// Publish-list parity (the publish-script half of the invariant):
// the directories in PUBLISH_DIRS (workspace-packages.mjs), which
// publish-package.mjs publishes, must name exactly the SDK_PUBLISHED packages.
// Without this, deleting an entry from PUBLISH_DIRS silently stops publishing
// that package while the tier check above stays green (it only inspects
// workspace manifests).
// ---------------------------------------------------------------------------
function checkPublishListParity(packages) {
  const byDir = new Map(packages.map(pkg => [pkg.relDir, pkg]));
  const publishedNames = new Set();
  for (const dir of PUBLISH_DIRS) {
    if (SKIP_DIRS.has(dir)) {
      continue; // platform/app: published as the prebuilt viewer, outside the SDK set
    }
    const pkg = byDir.get(dir);
    if (!pkg) {
      fail(dir, 'listed in PUBLISH_DIRS but not found in the workspace');
      continue;
    }
    const name = pkg.manifest.name || dir;
    if (PUBLISHED_TOOLING.includes(name)) {
      continue; // published tooling (create-ohif), outside the SDK parity set
    }
    publishedNames.add(name);
    if (!SDK_PUBLISHED.includes(name)) {
      fail(name, `listed in PUBLISH_DIRS (${dir}) but not in SDK_PUBLISHED`);
    }
  }
  for (const name of SDK_PUBLISHED) {
    if (!publishedNames.has(name)) {
      fail(name, 'in SDK_PUBLISHED but missing from PUBLISH_DIRS');
    }
  }
}

// ---------------------------------------------------------------------------
// Tarball helpers.
// ---------------------------------------------------------------------------
function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    shell: isWindows,
    ...options,
  });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || String(result.error || '')).trim();
    throw new Error(`${cmd} ${args.join(' ')} failed (exit ${result.status}): ${detail}`);
  }
  return result.stdout;
}

function listTarball(tgzPath) {
  // Entries come back as package/<path>; normalize to <path>.
  return run('tar', ['-tzf', tgzPath])
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(entry => entry.replace(/^package\//, ''));
}

function readTarballFile(tgzPath, entry) {
  return run('tar', ['-xOzf', tgzPath, `package/${entry}`]);
}

function normalizeTarget(target) {
  return target.replace(/^\.\//, '');
}

// Collect every string target reachable in an exports value, including nested
// condition objects.
function collectExportTargets(exportsValue, out = []) {
  if (typeof exportsValue === 'string') {
    out.push(exportsValue);
  } else if (exportsValue && typeof exportsValue === 'object') {
    for (const value of Object.values(exportsValue)) {
      collectExportTargets(value, out);
    }
  }
  return out;
}

function targetSatisfied(target, entrySet, entries) {
  const normalized = normalizeTarget(target);
  if (normalized.includes('*')) {
    // Wildcard subpath: assert the directory prefix exists in the tarball.
    const prefix = normalized.slice(0, normalized.indexOf('*'));
    return entries.some(entry => entry.startsWith(prefix));
  }
  return entrySet.has(normalized);
}

const isDeclarationFile = target => typeof target === 'string' && target.endsWith('.d.ts');
const isTypeScriptSource = target =>
  typeof target === 'string' && /\.(ts|tsx|mts|cts)$/.test(target) && !/\.d\.[cm]?ts$/.test(target);

/**
 * The problems of the TypeScript entries of a packed manifest. A consumer
 * compiles against the declarations of dist/types, which
 * scripts/build-declarations.mjs writes, and never against the sources: those
 * do not compile outside this repository (its path aliases, its own type
 * errors). So `types` names a .d.ts file, the root of an exports map has a
 * `types` condition, and so has every subpath that leads to TypeScript source.
 * A `types` condition comes first: TypeScript takes the first condition that
 * matches, and `default` always does. That the files exist is check (b).
 *
 * @returns {string[]}
 */
export function packedTypesProblems(packed) {
  const problems = [];
  if (!isDeclarationFile(packed.types)) {
    problems.push(
      `packed types is ${JSON.stringify(packed.types ?? null)}: it must name the root ` +
        'declaration file (dist/types/index.d.ts)'
    );
  }
  if (!packed.exports || typeof packed.exports !== 'object') {
    return problems;
  }
  for (const [subpath, value] of Object.entries(packed.exports)) {
    if (typeof value === 'string') {
      if (subpath === '.' || isTypeScriptSource(value)) {
        problems.push(
          `exports['${subpath}'] is '${value}' with no types condition: TypeScript consumers ` +
            (subpath === '.' ? 'get no declarations' : 'would compile the source')
        );
      }
      continue;
    }
    if (!value || typeof value !== 'object') {
      continue;
    }
    const needsTypes = subpath === '.' || collectExportTargets(value).some(isTypeScriptSource);
    if (!needsTypes) {
      continue;
    }
    if (!isDeclarationFile(value.types)) {
      problems.push(`exports['${subpath}'] has no types condition that names a .d.ts file`);
    } else if (Object.keys(value)[0] !== 'types') {
      problems.push(
        `exports['${subpath}']: the types condition must come first, or TypeScript takes ` +
          `'${Object.keys(value)[0]}'`
      );
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Per-tarball assertions, for every published package.
// ---------------------------------------------------------------------------

// The repository every published package must name. With provenance, npm
// compares repository.url of the packed manifest with the repository that
// published, and rejects the package when they differ.
const REPOSITORY_URL = 'https://github.com/OHIF/Viewers';

function verifyPublishedTarball(pkg, tarball, { requireBuiltViewer }) {
  const name = pkg.manifest.name;
  const entries = listTarball(tarball.path);
  const packed = JSON.parse(readTarballFile(tarball.path, 'package.json'));

  // (a) The tarball is of this package, at the version the workspace holds. A
  // folder of tarballs from another release would fail here.
  if (packed.name !== name || packed.version !== pkg.manifest.version) {
    fail(
      name,
      `tarball holds ${packed.name}@${packed.version}, but the workspace holds ` +
        `${name}@${pkg.manifest.version}`
    );
  }

  // (b) repository names this repository, in the full form. pnpm sends the
  // field as written, so the shorthand "OHIF/Viewers" would reach npm as is.
  const repository = packed.repository;
  const url = typeof repository === 'object' && repository ? repository.url : undefined;
  const normalizedUrl = String(url || '')
    .replace(/^git\+/, '')
    .replace(/\.git$/, '');
  if (normalizedUrl !== REPOSITORY_URL) {
    fail(
      name,
      `packed repository.url is ${JSON.stringify(url ?? repository ?? null)}; it must be ` +
        `'git+${REPOSITORY_URL}.git' for npm to accept the provenance`
    );
  } else if (repository.directory !== pkg.relDir) {
    fail(
      name,
      `packed repository.directory is ${JSON.stringify(repository.directory ?? null)}; ` +
        `it must be '${pkg.relDir}'`
    );
  }

  // (c) workspace: specifiers must have been rewritten to concrete versions.
  // npm cannot install a package that still names one. @ohif/app is outside
  // the SDK set, and its dependencies hold such specifiers.
  const depSections = JSON.stringify({
    dependencies: packed.dependencies || {},
    peerDependencies: packed.peerDependencies || {},
    optionalDependencies: packed.optionalDependencies || {},
  });
  if (depSections.includes('workspace:')) {
    fail(name, "packed dependencies still contain 'workspace:' specifiers");
  }

  // (d) @ohif/app is the prebuilt viewer, so its tarball holds the built dist.
  // The package has no build of its own in the pack step: it packs whatever
  // platform/app/dist holds, and an app build that did not run leaves it empty.
  // Checked for a folder of tarballs, which is a release. The pull request
  // check packs without building the viewer, so it has no dist to look for.
  if (pkg.relDir === 'platform/app' && !requireBuiltViewer) {
    console.log(`   ${name}: built viewer not checked (it is checked with --tarballs)`);
  }
  if (pkg.relDir === 'platform/app' && requireBuiltViewer) {
    if (!entries.includes('dist/index.html')) {
      fail(name, "tarball has no dist/index.html: the viewer was not built (run 'pnpm run build')");
    }
    if (!entries.some(entry => /^dist\/[^/]+\.js$/.test(entry))) {
      fail(name, 'tarball has no JavaScript bundle in dist: the viewer was not built');
    }
  }
}

// ---------------------------------------------------------------------------
// Per-tarball assertions, for the SDK set.
// ---------------------------------------------------------------------------
function verifyTarball(pkg, tgzPath) {
  const name = pkg.manifest.name;
  const entries = listTarball(tgzPath);
  const entrySet = new Set(entries);
  const packed = JSON.parse(readTarballFile(tgzPath, 'package.json'));
  const isExtension = pkg.relDir.startsWith('extensions/');
  const isMode = pkg.relDir.startsWith('modes/');
  let mainMissing = false;

  // (a) main points at the dist UMD bundle and the file is in the tarball.
  if (packed.main) {
    if ((isExtension || isMode) && !/^dist\/ohif-[a-z0-9-]+\.umd\.js$/.test(packed.main)) {
      fail(name, `packed main '${packed.main}' does not match dist/ohif-*.umd.js`);
    }
    if (!entrySet.has(normalizeTarget(packed.main))) {
      fail(name, `main target '${packed.main}' missing from tarball`);
      mainMissing = true;
    }
  } else {
    fail(name, 'packed manifest has no main field');
  }

  // (b) module, types, and every exports target resolve to packed entries.
  for (const [field, value] of [
    ['module', packed.module],
    ['types', packed.types],
  ]) {
    if (typeof value === 'string' && !targetSatisfied(value, entrySet, entries)) {
      fail(name, `${field} target '${value}' missing from tarball`);
    }
  }
  if (packed.exports) {
    for (const target of collectExportTargets(packed.exports)) {
      if (!targetSatisfied(target, entrySet, entries)) {
        fail(name, `exports target '${target}' missing from tarball`);
      }
    }
  }

  // (b2) The TypeScript entries name declarations, never sources.
  for (const problem of packedTypesProblems(packed)) {
    fail(name, problem);
  }

  // (c) plugin-discovery keywords.
  if (isExtension && !(packed.keywords || []).includes('ohif-extension')) {
    fail(name, "keywords missing 'ohif-extension'");
  }
  if (isMode && !(packed.keywords || []).includes('ohif-mode')) {
    fail(name, "keywords missing 'ohif-mode'");
  }

  // (d) publishConfig overrides consumed by pnpm; access is public.
  const packedPublishConfig = packed.publishConfig || {};
  for (const field of ['main', 'module', 'types', 'exports']) {
    if (field in packedPublishConfig) {
      fail(name, `packed publishConfig still contains '${field}' (override not consumed)`);
    }
  }
  if (packedPublishConfig.access !== 'public') {
    fail(name, "packed publishConfig.access is not 'public'");
  }

  // (e) tarball ships a dist UMD bundle and the source entry point.
  if (!entries.some(entry => /^dist\/.*\.umd\.js$/.test(entry))) {
    fail(name, 'tarball contains no dist/*.umd.js bundle');
  }
  const srcEntry = pkg.manifest.module; // source manifest, pre-override
  if (typeof srcEntry === 'string' && srcEntry.startsWith('src/') && !entrySet.has(srcEntry)) {
    fail(name, `source entry '${srcEntry}' missing from tarball`);
  }

  // (f) React-singleton guard: no react/react-dom code bundled into the UMD
  // output (regression test for the externals contract).
  //
  // One exemption: `react/compiler-runtime`. The React Compiler imports it from
  // every compiled component, and the string externals ('react', 'react-dom',
  // 'react/jsx-runtime') match the bare specifier only, so the shim is bundled.
  // It is not a copy of React: it is a few lines whose sole dependency is
  // `require('react')`, which does hit the external and resolves to the host's
  // React (see the analysis in babel.config.js). The exemption is by exact file
  // name AND by size, so a future React that put real code under this name
  // would fail here rather than slip through.
  const COMPILER_RUNTIME_SHIM =
    /node_modules\/react\/(compiler-runtime\.js|cjs\/react-compiler-runtime\.(production|development)\.js)$/;
  const COMPILER_RUNTIME_SHIM_MAX_CHARS = 2048;
  let mapsInspected = 0;
  let shimsAllowed = 0;
  for (const entry of entries) {
    if (!/^dist\/.*\.umd\.js\.map$/.test(entry)) {
      continue;
    }
    let sources = [];
    let sourcesContent = [];
    try {
      const map = JSON.parse(readTarballFile(tgzPath, entry));
      sources = map.sources || [];
      sourcesContent = map.sourcesContent || [];
    } catch (error) {
      fail(name, `could not parse sourcemap '${entry}': ${error.message}`);
      continue;
    }
    mapsInspected += 1;
    const offenders = [];
    sources.forEach((source, index) => {
      if (!source.includes('node_modules/react/') && !source.includes('node_modules/react-dom/')) {
        return;
      }
      if (COMPILER_RUNTIME_SHIM.test(source)) {
        const content = sourcesContent[index];
        // Without the content the size limit below can't be checked, so the
        // exemption can't be granted: a map may omit sourcesContent, or leave
        // a null entry, and either would otherwise pass as size 0.
        if (typeof content !== 'string') {
          offenders.push(
            `${source} (no source content in the map: cannot confirm it is the compiler-runtime shim)`
          );
          return;
        }
        const size = content.length;
        if (size <= COMPILER_RUNTIME_SHIM_MAX_CHARS) {
          shimsAllowed += 1;
          return;
        }
        offenders.push(`${source} (${size} chars: too large to be the compiler-runtime shim)`);
        return;
      }
      offenders.push(source);
    });
    if (offenders.length > 0) {
      fail(
        name,
        `bundled react/react-dom detected in '${entry}' (${offenders.length} sources, e.g. ${offenders[0]})`
      );
    }
  }
  // (f2) Same guard against the bundle text, so it also covers tarballs that
  // ship no sourcemap. CI's shared QUICK_BUILD=true turns devtool off for the
  // package builds, so released tarballs (and, before this check, the PR
  // gate's) carried no maps and (f) had nothing to inspect -- which is how
  // @ohif/core 3.14.0-beta.36 shipped with a full copy of React inside.
  // Markers are string literals that survive minification and appear only in
  // React itself, never in the compiler-runtime shim or in code that merely
  // calls React:
  //   - React core assigns its internals export; the shim only reads it.
  //   - react-dom's production error formatter prefix.
  const REACT_CORE_MARKER =
    /__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE\s*=(?!=)/;
  const REACT_DOM_MARKER = /Minified React error/;
  let bundlesScanned = 0;
  for (const entry of entries) {
    if (!/^dist\/.*\.umd\.js$/.test(entry)) {
      continue;
    }
    let text;
    try {
      text = readTarballFile(tgzPath, entry);
    } catch (error) {
      fail(name, `could not read bundle '${entry}': ${error.message}`);
      continue;
    }
    bundlesScanned += 1;
    if (REACT_CORE_MARKER.test(text)) {
      fail(name, `bundle '${entry}' contains a copy of React (core internals export defined)`);
    }
    if (REACT_DOM_MARKER.test(text)) {
      fail(name, `bundle '${entry}' contains a copy of react-dom`);
    }
  }
  // Printed so CI output shows whether the guard had anything to inspect.
  console.log(
    `   ${name}: react-singleton guard inspected ${mapsInspected} sourcemap(s) ` +
      `(allowed ${shimsAllowed} compiler-runtime shim source(s)), ` +
      `scanned ${bundlesScanned} bundle(s) for React markers`
  );

  // (g) No published SDK package may peer-depend on the legacy @ohif/ui: the
  // host never provides it to plugins (it is absent from hostSharedPackages).
  // Originally a regression test for extensions/cornerstone, which declared it.
  if ('@ohif/ui' in (packed.peerDependencies || {})) {
    fail(name, "peerDependencies contain the legacy '@ohif/ui'");
  }

  return { mainMissing };
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------
// The tarballs to check: those of the given folder, or, without one, a fresh
// pack of every published package. Returns [] when there are none to check; the
// reason is then one of the failures.
function loadTarballs(tarballsDir) {
  try {
    if (tarballsDir) {
      return readPackedPackages(tarballsDir).packages;
    }
    const outDir = path.join(os.tmpdir(), 'ohif-verify');
    fs.rmSync(outDir, { recursive: true, force: true });
    packPackages(outDir, { rootDir: repoRoot });
    return readPackedPackages(outDir).packages;
  } catch (error) {
    if (String(error.message).includes('CANNOT_RESOLVE_WORKSPACE_PROTOCOL')) {
      fail(
        'pnpm pack',
        'could not resolve a workspace: dependency because it is not ' +
          "linked in the package's node_modules. The local install is stale " +
          "relative to the manifest; run 'pnpm install --no-frozen-lockfile' " +
          'and retry.'
      );
    } else {
      fail('tarballs', error.message);
    }
    return [];
  }
}

function main() {
  const { values } = parseArgs({ options: { tarballs: { type: 'string' } } });

  const packages = enumeratePackages();
  checkPublishTier(packages);
  checkPublishListParity(packages);

  const byDir = new Map(packages.map(pkg => [pkg.relDir, pkg]));
  const failuresBeforeLoad = failures.length;
  const tarballs = loadTarballs(values.tarballs);
  const tarballsLoaded = failures.length === failuresBeforeLoad;
  const sdkPackages = packages.filter(pkg => SDK_PUBLISHED.includes(pkg.manifest.name));

  // Every published package has a tarball in the folder. When the tarballs
  // could not be loaded, the failure of the load names the cause, and this
  // check would only repeat it for every package.
  if (tarballsLoaded) {
    const packedDirs = new Set(tarballs.map(tarball => tarball.dir));
    for (const dir of PUBLISH_DIRS) {
      if (!packedDirs.has(dir)) {
        fail(dir, 'is in PUBLISH_DIRS but has no tarball in the folder');
      }
    }
  }

  let packedCount = 0;
  let mainMissingCount = 0;
  const sdkTarballs = [];
  let sdkContractHolds = true;
  for (const tarball of tarballs) {
    const pkg = byDir.get(tarball.dir);
    if (!pkg) {
      fail(tarball.name, `tarball is for ${tarball.dir}, which is not a workspace package`);
      continue;
    }
    const name = pkg.manifest.name;
    const failuresBefore = failures.length;
    verifyPublishedTarball(pkg, tarball, { requireBuiltViewer: Boolean(values.tarballs) });
    if (SDK_PUBLISHED.includes(name)) {
      packedCount += 1;
      const { mainMissing } = verifyTarball(pkg, tarball.path);
      if (mainMissing) {
        mainMissingCount += 1;
      }
      sdkTarballs.push({ name, path: tarball.path });
      sdkContractHolds = sdkContractHolds && failures.length === failuresBefore;
    }
    if (failures.length === failuresBefore) {
      console.log(`OK ${name} (${tarball.file})`);
    }
  }

  // (4) The consumer type check, once every SDK tarball is there and holds
  // the contract above: without its declarations, a package would only repeat
  // here what its contract failure says.
  if (tarballsLoaded && sdkContractHolds && sdkTarballs.length === SDK_PUBLISHED.length) {
    try {
      const ts = loadTypeScript();
      const result = checkSdkConsumerTypes({ tarballs: sdkTarballs, ts, repoRoot });
      for (const failure of result.failures) {
        fail('consumer types', failure);
      }
      if (!result.failures.length) {
        console.log(`OK ${result.summary}`);
      }
    } catch (error) {
      fail('consumer types', error.message);
    }
  } else if (sdkTarballs.length) {
    console.log('   consumer type check not run: the SDK tarballs fail the contract above');
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} tarball contract failure(s):`);
    for (const failure of failures) {
      console.error(`  FAIL ${failure}`);
    }
    if (packedCount > 0 && mainMissingCount === packedCount) {
      console.error(
        '\nHint: every package is missing its built bundle. Run ' +
          "'pnpm run build:package-all && pnpm run build:package-all-1' first."
      );
    } else if (
      failures.some(failure => /: types target '.*' missing from tarball$/.test(failure))
    ) {
      console.error(
        '\nHint: declarations are missing. The package build writes them (build:types, ' +
          'scripts/build-declarations.mjs), and when it cannot, it says what stops it: run ' +
          "'pnpm run build:types' in the package."
      );
    }
    process.exit(1);
  }

  console.log(
    `\nAll checks passed: ${tarballs.length} published tarball(s) verified, ` +
      `${sdkPackages.length} of them against the SDK contract and its consumer types; ` +
      `${packages.length - tarballs.length} workspace package(s) confirmed private.`
  );
}

// Runs only when this file is the script, not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
