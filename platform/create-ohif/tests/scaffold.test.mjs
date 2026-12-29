// Scaffold-behavior tests. Runs the real bin (no network, no install)
// into mkdtemp dirs and asserts the emitted trees for every template:
// extension (module selection per the MODULES table in the bin), mode,
// workspace, deployment, the in-tree and inside-a-workspace contexts, and the
// refusal cases. The migrate subcommand is covered by migrate.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/create-ohif.mjs', import.meta.url));
const selfPkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
// The bin runs from this checkout, so it targets the checkout's version.
const checkoutPkg = JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
// Standalone peer range mirrors hostPeerRange() in the bin.
const [major, minor] = checkoutPkg.version.split('.');
const hostRange = `>=${major}.${minor}.0-beta.0 <${Number(major) + 1}`;

const GETTER_FILES = {
  viewport: ['src/getViewportModule.tsx', 'src/viewports/ExampleViewport.tsx'],
  panel: ['src/getPanelModule.tsx', 'src/panels/ExamplePanel.tsx'],
  commands: ['src/commandsModule.ts'],
  // The handler's split rule ships as a customization module entry.
  sopClassHandler: ['src/getSopClassHandlerModule.ts', 'src/getCustomizationModule.ts'],
  toolbar: ['src/getToolbarModule.tsx'],
  hangingProtocol: ['src/getHangingProtocolModule.ts'],
};
const ALL_MODULES = Object.keys(GETTER_FILES);
const GETTER_NAMES = {
  viewport: 'getViewportModule',
  panel: 'getPanelModule',
  commands: 'getCommandsModule',
  sopClassHandler: 'getSopClassHandlerModule',
  toolbar: 'getToolbarModule',
  hangingProtocol: 'getHangingProtocolModule',
};
// Getters a module key wires besides its own.
const EXTRA_GETTERS = {
  sopClassHandler: ['getCustomizationModule'],
};

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'coh-scaffold-'));
}

function run(args, options = {}) {
  return spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', ...options });
}

function scaffold(args, options = {}) {
  const result = run(args, options);
  assert.equal(result.status, 0, `bin failed:\n${result.stderr}\n${result.stdout}`);
  return result.stdout;
}

function listFiles(root) {
  const out = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const entryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(entryPath);
      } else {
        out.push(entryPath);
      }
    }
  };
  walk(root);
  return out;
}

function assertNoTokens(root) {
  for (const file of listFiles(root)) {
    assert.ok(
      !fs.readFileSync(file, 'utf8').includes('{{'),
      `unsubstituted template token left in ${path.relative(root, file)}`
    );
  }
}

function readPkg(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
}

const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));

// ---------------------------------------------------------------------------
// Standalone extension
// ---------------------------------------------------------------------------

test('standalone extension, default module selection (viewport)', () => {
  const parent = tmp();
  scaffold(['my-extension', '--template', 'extension', '--yes', '--dir', parent]);
  const dir = path.join(parent, 'my-extension');

  // Always-emitted tree + build/config files.
  for (const rel of [
    'package.json',
    'README.md',
    'AGENTS.md',
    'tsconfig.json',
    'tailwind.config.js',
    'public/.gitkeep',
    'src/index.tsx',
    'src/id.ts',
    'src/styles.css',
    'src/__tests__/harness.ts',
    'src/__tests__/extension.test.ts',
  ]) {
    assert.ok(exists(dir, rel), `missing ${rel}`);
  }

  // Underscore-rename applied: dotfiles restored, no underscore leftovers.
  for (const rel of ['.gitignore', '.prettierrc', '.npmrc', '.rspack/rspack.prod.js', '.rspack/pluginExternals.js']) {
    assert.ok(exists(dir, rel), `missing renamed ${rel}`);
  }
  for (const rel of ['_gitignore', '_prettierrc', '_npmrc', '_rspack']) {
    assert.ok(!exists(dir, rel), `underscore artifact ${rel} must not remain`);
  }
  // Double-underscore names are exempt from the rename pass.
  assert.ok(exists(dir, 'src/__tests__'), 'src/__tests__ must survive untouched');

  assert.equal(fs.readFileSync(path.join(dir, '.npmrc'), 'utf8').trim(), 'auto-install-peers=false');
  // pnpm 12 reads the peer guard only from pnpm-workspace.yaml.
  assert.match(
    fs.readFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'utf8'),
    /^autoInstallPeers: false$/m,
    'pnpm-workspace.yaml must set autoInstallPeers: false'
  );
  assertNoTokens(dir);

  // package.json contract: name stamped, working-tree module -> src, publish
  // overrides -> dist, standalone peer range.
  const pkg = readPkg(dir);
  assert.equal(pkg.name, 'my-extension');
  assert.deepEqual(pkg.keywords, ['ohif-extension']);
  assert.equal(pkg.main, 'dist/index.umd.js');
  assert.equal(pkg.module, 'src/index.tsx');
  assert.deepEqual(pkg.files, ['dist', 'src', 'public', 'README.md']);
  assert.deepEqual(pkg.publishConfig, {
    access: 'public',
    main: 'dist/index.umd.js',
    module: 'dist/index.umd.js',
  });
  assert.equal(pkg.peerDependencies['@ohif/core'], hostRange);
  assert.ok(!('exports' in pkg), 'templates deliberately ship no exports map');

  // id contract: src/id.ts derives the id from package.json name.
  const idTs = fs.readFileSync(path.join(dir, 'src/id.ts'), 'utf8');
  assert.ok(idTs.includes("from '../package.json'"), 'id.ts must read package.json');
  const index = fs.readFileSync(path.join(dir, 'src/index.tsx'), 'utf8');
  assert.ok(index.includes("from './id'"), 'index.tsx must import the id');

  // Default selection = viewport only: the other five getters leave neither
  // files nor index.tsx references.
  for (const rel of GETTER_FILES.viewport) {
    assert.ok(exists(dir, rel), `missing selected-module file ${rel}`);
  }
  assert.ok(index.includes('getViewportModule'));
  for (const key of ALL_MODULES.filter(k => k !== 'viewport')) {
    for (const rel of GETTER_FILES[key]) {
      assert.ok(!exists(dir, rel), `unselected-module file ${rel} must be deleted`);
    }
    for (const getter of [GETTER_NAMES[key], ...(EXTRA_GETTERS[key] ?? [])]) {
      assert.ok(!index.includes(getter), `index.tsx must not reference ${getter}`);
    }
  }
  assert.ok(!exists(dir, 'src/panels'), 'emptied module dirs are pruned');
  assert.ok(!index.includes('<ohif-module:'), 'marker lines must be stripped');
});

test('standalone extension with all six modules keeps every getter', () => {
  const parent = tmp();
  scaffold([
    'full-extension',
    '-t',
    'extension',
    '--modules',
    ALL_MODULES.join(','),
    '--yes',
    '--dir',
    parent,
  ]);
  const dir = path.join(parent, 'full-extension');
  const index = fs.readFileSync(path.join(dir, 'src/index.tsx'), 'utf8');
  for (const key of ALL_MODULES) {
    for (const rel of GETTER_FILES[key]) {
      assert.ok(exists(dir, rel), `missing ${rel}`);
    }
    for (const getter of [GETTER_NAMES[key], ...(EXTRA_GETTERS[key] ?? [])]) {
      // Imported, and a property of the extension object.
      assert.ok(index.includes(`import ${getter} from`), `index.tsx must import ${getter}`);
      assert.match(index, new RegExp(`^\\s+${getter},$`, 'm'), `index.tsx must wire ${getter}`);
    }
  }
  assert.ok(!index.includes('<ohif-module:'), 'marker lines must be stripped');
  assertNoTokens(dir);
});

test('the extension examples target the current viewport and display set contracts', () => {
  const parent = tmp();
  scaffold([
    'contract-ext',
    '-t',
    'extension',
    '--modules',
    ALL_MODULES.join(','),
    '-y',
    '--dir',
    parent,
  ]);
  const dir = path.join(parent, 'contract-ext');
  const read = rel => fs.readFileSync(path.join(dir, rel), 'utf8');

  // The grid waits for every pane to report that it shows its display sets.
  assert.match(read('src/viewports/ExampleViewport.tsx'), /onViewportReady\?\.\(\)/);

  // The display set service gives split-rule display sets to the handler that
  // declares the rule's handler name, and never calls getDisplaySetsFromSeries.
  const handler = read('src/getSopClassHandlerModule.ts');
  assert.match(handler, /handlerNames: \[HANDLER_NAME\]/);
  assert.match(handler, /^\s+extendDisplaySet,$/m);
  assert.match(handler, /handler: HANDLER_NAME,/);
  assert.doesNotMatch(handler, /getDisplaySetsFromSeries\s*[(,:=]/);
  // The rule reaches a mode through a customization module entry, which the
  // comment names by its substituted id.
  const customization = read('src/getCustomizationModule.ts');
  assert.match(customization, /name: 'exampleDisplaySetRule'/);
  assert.ok(customization.includes("'contract-ext.customizationModule.exampleDisplaySetRule'"));
});

test('--modules also accepts spaces, as PowerShell passes an unquoted list', () => {
  const parent = tmp();
  scaffold([
    'spaced-extension',
    '-t',
    'extension',
    '--modules',
    'viewport panel',
    '--yes',
    '--dir',
    parent,
  ]);
  const dir = path.join(parent, 'spaced-extension');
  for (const key of ['viewport', 'panel']) {
    for (const rel of GETTER_FILES[key]) {
      assert.ok(exists(dir, rel), `missing ${rel}`);
    }
  }
});

test('standalone extension with an empty module selection scaffolds id + preRegistration only', () => {
  const parent = tmp();
  scaffold(['empty-extension', '-t', 'extension', '--modules', '', '--yes', '--dir', parent]);
  const dir = path.join(parent, 'empty-extension');
  const index = fs.readFileSync(path.join(dir, 'src/index.tsx'), 'utf8');
  for (const key of ALL_MODULES) {
    for (const rel of GETTER_FILES[key]) {
      assert.ok(!exists(dir, rel), `${rel} must be deleted`);
    }
    assert.ok(!index.includes(GETTER_NAMES[key]));
  }
  assert.ok(index.includes('preRegistration'));
  assert.ok(exists(dir, 'src/styles.css'), 'always-emitted files survive an empty selection');
});

test('--scope prepends the scope; the directory uses the unscoped name', () => {
  const parent = tmp();
  const stdout = scaffold(['ext', '--scope', '@acme', '-t', 'extension', '-y', '--dir', parent]);
  const dir = path.join(parent, 'ext');
  assert.ok(fs.existsSync(dir), 'directory is the unscoped name');
  assert.equal(readPkg(dir).name, '@acme/ext');
  // Runtime descriptor guidance uses the scoped name and unscoped dir path.
  assert.ok(stdout.includes('"packageName": "@acme/ext"'), stdout);
  assert.ok(stdout.includes('/plugins/ext/0.0.1/index.umd.js'), stdout);
});

// ---------------------------------------------------------------------------
// Mode template (how it differs from the extension template)
// ---------------------------------------------------------------------------

test('standalone mode scaffold: TS entry, no CSS or Tailwind, no React toolchain', () => {
  const parent = tmp();
  const stdout = scaffold(['my-mode', '--template', 'mode', '--yes', '--dir', parent]);
  const dir = path.join(parent, 'my-mode');

  for (const rel of [
    'package.json',
    'README.md',
    'AGENTS.md',
    'tsconfig.json',
    '.gitignore',
    '.prettierrc',
    '.npmrc',
    '.rspack/rspack.prod.js',
    '.rspack/pluginExternals.js',
    'src/index.ts',
    'src/id.ts',
    'src/toolbarButtons.ts',
    'src/__tests__/mode.test.ts',
  ]) {
    assert.ok(exists(dir, rel), `missing ${rel}`);
  }
  // No CSS/Tailwind pipeline, no public/, no module selection.
  for (const rel of ['src/styles.css', 'tailwind.config.js', 'public']) {
    assert.ok(!exists(dir, rel), `mode template must not emit ${rel}`);
  }
  assertNoTokens(dir);

  const pkg = readPkg(dir);
  assert.equal(pkg.name, 'my-mode');
  assert.deepEqual(pkg.keywords, ['ohif-mode']);
  // No public/ folder, but listed like the extension's and migrate's, so a
  // public/ the author adds later ships in the published package (the app
  // build copies a mode's public/ too).
  assert.deepEqual(pkg.files, ['dist', 'src', 'public', 'README.md']);
  assert.equal(pkg.module, 'src/index.ts');
  for (const peer of ['@ohif/core', '@ohif/extension-cornerstone', '@ohif/extension-default']) {
    assert.equal(pkg.peerDependencies[peer], hostRange, peer);
  }
  assert.deepEqual(
    Object.keys(pkg.devDependencies).sort(),
    ['@rspack/cli', '@rspack/core', 'cross-env', 'typescript', 'vitest'],
    'mode devDeps carry no react/css/tailwind toolchain'
  );

  // Build config delta: TS entry, no CSS extraction; UMD contract intact.
  const rspackConfig = fs.readFileSync(path.join(dir, '.rspack/rspack.prod.js'), 'utf8');
  assert.ok(rspackConfig.includes("'../src/index.ts'"));
  assert.ok(!rspackConfig.includes('CssExtractRspackPlugin'));
  assert.ok(rspackConfig.includes("library: { name: pkg.name, type: 'umd' },"));

  // Self-contained modeFactory: no i18next anywhere in src/.
  for (const file of listFiles(path.join(dir, 'src'))) {
    assert.ok(!fs.readFileSync(file, 'utf8').includes('i18next'), `${file} must not import i18next`);
  }
  const stampedIndex = fs.readFileSync(path.join(dir, 'src/index.ts'), 'utf8');
  // extensionDependencies uses the same range as the package.json peers.
  assert.ok(stampedIndex.includes(`'@ohif/extension-default': '${hostRange}'`));
  assert.ok(stampedIndex.includes(`'@ohif/extension-cornerstone': '${hostRange}'`));
  // The default extension's image handler is `image` (it was `stack`), and the
  // services tear down their own state after onModeExit.
  assert.ok(stampedIndex.includes("'@ohif/extension-default.sopClassHandlerModule.image'"));
  assert.ok(!stampedIndex.includes('sopClassHandlerModule.stack'));
  assert.ok(!/Service\.destroy\(\)/.test(stampedIndex), 'onModeExit must not destroy services');

  // Runtime descriptor guidance: modes have no styles entry.
  assert.ok(stdout.includes('under "modes"'), stdout);
  assert.ok(!stdout.includes('"styles"'), stdout);
});

// ---------------------------------------------------------------------------
// Workspace template
// ---------------------------------------------------------------------------

test('workspace scaffold emits the committed manifest and the managed-harness layout', () => {
  const parent = tmp();
  scaffold(['my-workspace', '-t', 'workspace', '--yes', '--dir', parent]);
  const dir = path.join(parent, 'my-workspace');

  for (const rel of [
    'package.json',
    'ohif.config.json',
    'config/app-config.js',
    'Dockerfile',
    'scripts/ohif.mjs',
    'extensions/.gitkeep',
    'modes/.gitkeep',
    '.gitignore',
  ]) {
    assert.ok(exists(dir, rel), `missing ${rel}`);
  }
  assertNoTokens(dir);

  const pkg = readPkg(dir);
  assert.equal(pkg.name, 'my-workspace');
  assert.equal(pkg.private, true, 'a workspace is the user repo, never published');
  for (const script of ['dev', 'build', 'doctor', 'plugin', 'harness']) {
    assert.ok(String(pkg.scripts[script]).includes('scripts/ohif.mjs'), `script ${script}`);
  }

  // The committed manifest: pinned OHIF version, empty plugin list, app config.
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'ohif.config.json'), 'utf8'));
  assert.equal(manifest.ohifVersion, checkoutPkg.version);
  assert.deepEqual(manifest.plugins, []);
  assert.equal(manifest.appConfig, 'config/app-config.js');

  // .ohif/ is machine-managed and must be ignored, never scaffolded.
  assert.ok(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').includes('.ohif/'));
  assert.ok(!exists(dir, '.ohif'));
});

test('scaffolding inside a workspace lands in extensions|modes and appends to ohif.config.json', () => {
  const parent = tmp();
  scaffold(['team-ws', '-t', 'workspace', '--yes', '--dir', parent]);
  const wsDir = path.join(parent, 'team-ws');

  const extOut = scaffold(['ws-ext', '-t', 'extension', '--yes'], { cwd: wsDir });
  // Workspace detection also walks up from subdirectories.
  const modeOut = scaffold(['ws-mode', '-t', 'mode', '--yes'], {
    cwd: path.join(wsDir, 'modes'),
  });

  const extDir = path.join(wsDir, 'extensions', 'ws-ext');
  const modeDir = path.join(wsDir, 'modes', 'ws-mode');
  assert.ok(fs.existsSync(path.join(extDir, 'package.json')));
  assert.ok(fs.existsSync(path.join(modeDir, 'package.json')));

  // Workspace plugins build standalone (host peers, own .npmrc) — the harness
  // links them via directory entries, not via the monorepo workspace protocol.
  assert.equal(readPkg(extDir).peerDependencies['@ohif/core'], hostRange);
  assert.ok(fs.existsSync(path.join(extDir, '.npmrc')));

  const manifest = JSON.parse(fs.readFileSync(path.join(wsDir, 'ohif.config.json'), 'utf8'));
  assert.deepEqual(manifest.plugins, [
    { packageName: 'ws-ext', directory: './extensions/ws-ext' },
    { packageName: 'ws-mode', directory: './modes/ws-mode' },
  ]);
  assert.ok(extOut.includes('Added to ohif.config.json'), extOut);
  assert.ok(modeOut.includes('Added to ohif.config.json'), modeOut);

  // Re-scaffolding the same name refuses (dir exists) and never duplicates
  // the manifest entry.
  const again = run(['ws-ext', '-t', 'extension', '--yes'], { cwd: wsDir });
  assert.notEqual(again.status, 0);
  const after = JSON.parse(fs.readFileSync(path.join(wsDir, 'ohif.config.json'), 'utf8'));
  assert.equal(after.plugins.filter(p => p.packageName === 'ws-ext').length, 1);
});

test('--dir into a workspace extensions|modes folder registers it like a workspace scaffold', () => {
  const parent = tmp();
  scaffold(['dir-ws', '-t', 'workspace', '--yes', '--dir', parent]);
  const wsDir = path.join(parent, 'dir-ws');

  // A relative --dir resolves from the current folder.
  const extOut = scaffold(['dir-ext', '-t', 'extension', '--yes', '--dir', 'extensions'], {
    cwd: wsDir,
  });
  const modeOut = scaffold(['dir-mode', '-t', 'mode', '--yes', '--dir', path.join(wsDir, 'modes')]);

  assert.ok(fs.existsSync(path.join(wsDir, 'extensions', 'dir-ext', 'package.json')));
  assert.ok(fs.existsSync(path.join(wsDir, 'modes', 'dir-mode', 'package.json')));
  const manifest = JSON.parse(fs.readFileSync(path.join(wsDir, 'ohif.config.json'), 'utf8'));
  assert.deepEqual(manifest.plugins, [
    { packageName: 'dir-ext', directory: './extensions/dir-ext' },
    { packageName: 'dir-mode', directory: './modes/dir-mode' },
  ]);
  assert.ok(extOut.includes('Added to ohif.config.json'), extOut);
  assert.ok(modeOut.includes('Added to ohif.config.json'), modeOut);
});

test('--dir elsewhere, run from inside a workspace, leaves the workspace alone', () => {
  const parent = tmp();
  scaffold(['dir-ws2', '-t', 'workspace', '--yes', '--dir', parent]);
  const wsDir = path.join(parent, 'dir-ws2');
  const elsewhere = tmp();

  const stdout = scaffold(['own-ext', '-t', 'extension', '--yes', '--dir', elsewhere], {
    cwd: wsDir,
  });
  assert.ok(fs.existsSync(path.join(elsewhere, 'own-ext', 'package.json')));
  const manifest = JSON.parse(fs.readFileSync(path.join(wsDir, 'ohif.config.json'), 'utf8'));
  assert.deepEqual(manifest.plugins, []);
  assert.ok(!stdout.includes('Added to ohif.config.json'), stdout);
});

// ---------------------------------------------------------------------------
// Deployment template
// ---------------------------------------------------------------------------

test('deployment scaffold is config-only', () => {
  const parent = tmp();
  const stdout = scaffold(['my-deployment', '-t', 'deployment', '--yes', '--dir', parent]);
  const dir = path.join(parent, 'my-deployment');

  assert.deepEqual(
    listFiles(dir)
      .map(file => path.relative(dir, file))
      .sort(),
    ['README.md', 'app-config.js', 'docker-compose.yml'],
    'deployment emits exactly the three config files (no code, no package.json)'
  );
  assertNoTokens(dir);
  assert.ok(fs.readFileSync(path.join(dir, 'app-config.js'), 'utf8').includes('window.config'));
  const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  assert.ok(
    readme.includes(`coreVersionRange: '${hostRange}'`),
    'descriptor coreVersionRange uses the peer range shape the current host accepts'
  );
  assert.ok(
    !readme.includes(`^${checkoutPkg.version}`),
    'descriptor coreVersionRange must not use a raw caret the lagging host would reject'
  );
  assert.ok(stdout.includes('APP_CONFIG="$(cat app-config.js)" docker compose up'), stdout);
  // --dir put the folder outside the current one, so the cd line names its
  // full path, not just my-deployment.
  assert.ok(
    stdout.split('\n').some(line => /^\s+cd /.test(line) && line.includes(dir)),
    stdout
  );
});

test('the next steps quote a folder path with a space and put one command per line', () => {
  const parent = path.join(tmp(), 'my plugins');
  fs.mkdirSync(parent);
  const stdout = scaffold(['spaced-ext', '-t', 'extension', '--yes', '--dir', parent]);
  const dir = path.join(parent, 'spaced-ext');
  assert.ok(stdout.includes(`  cd "${dir}"\n  pnpm install\n  pnpm build\n`), stdout);
  assert.ok(!stdout.includes('&&'), stdout);
});

// ---------------------------------------------------------------------------
// In-tree context against a fake checkout
// ---------------------------------------------------------------------------

function makeFakeCheckout() {
  const root = path.join(tmp(), 'fake-viewers');
  fs.mkdirSync(path.join(root, 'platform', 'app'), { recursive: true });
  fs.mkdirSync(path.join(root, 'extensions'));
  fs.mkdirSync(path.join(root, 'modes'));
  fs.mkdirSync(path.join(root, '.rspack'));
  fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'extensions/*'\n  - 'modes/*'\n");
  // Root manifest: in-tree scaffolds take the checkout's lockstep version.
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'fake-viewers-root', private: true, version: '9.9.9-beta.1' }, null, 2)
  );
  fs.writeFileSync(
    path.join(root, 'platform', 'app', 'pluginConfig.json'),
    JSON.stringify({ extensions: [], modes: [], public: [] }, null, 2)
  );
  fs.copyFileSync(
    fileURLToPath(new URL('../../../.rspack/pluginExternals.js', import.meta.url)),
    path.join(root, '.rspack', 'pluginExternals.js')
  );
  return root;
}

test('--in-tree scaffolds into the checkout with workspace peers and minimal devDeps', () => {
  const root = makeFakeCheckout();
  const stdout = scaffold(['tree-ext', '-t', 'extension', '--in-tree', '--yes'], {
    cwd: path.join(root, 'extensions'),
  });
  const dir = path.join(root, 'extensions', 'tree-ext');
  assert.ok(fs.existsSync(dir), 'lands in <checkout>/extensions/');

  const pkg = readPkg(dir);
  assert.equal(pkg.peerDependencies['@ohif/core'], 'workspace:*');
  assert.deepEqual(pkg.devDependencies, { 'cross-env': '7.0.3', vitest: '3.2.7' });
  assert.equal(pkg.scripts.typecheck, undefined, 'typecheck dropped in-tree (tsc resolves from root)');
  assert.equal(pkg.packageManager, undefined, "the checkout root's packageManager governs in-tree");
  assert.ok(!exists(dir, '.npmrc'), 'root .npmrc governs in-tree installs');
  assert.ok(
    !exists(dir, 'pnpm-workspace.yaml'),
    'root pnpm-workspace.yaml governs in-tree installs'
  );
  assert.equal(pkg.private, true, 'in-tree plugins are app-only (verify-tarballs tier rule)');
  assert.equal(pkg.version, '9.9.9-beta.1', "in-tree plugins take the checkout's lockstep version");
  assertNoTokens(dir);

  // Guidance output: the schema-valid pluginConfig line, never an automatic edit.
  assert.ok(stdout.includes('pnpm run install:update-lockfile'), stdout);
  assert.ok(stdout.includes('{ "packageName": "tree-ext" }'), stdout);
  assert.ok(stdout.includes('pluginConfig.json'), stdout);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(root, 'platform', 'app', 'pluginConfig.json'), 'utf8')),
    { extensions: [], modes: [], public: [] },
    'pluginConfig.json is guidance-only; the bin must not edit it'
  );
});

test('--in-tree mode scaffolds into modes/', () => {
  const root = makeFakeCheckout();
  const stdout = scaffold(['tree-mode', '-t', 'mode', '--in-tree', '--yes'], { cwd: root });
  const dir = path.join(root, 'modes', 'tree-mode');
  assert.ok(fs.existsSync(dir));
  const pkg = readPkg(dir);
  assert.equal(pkg.peerDependencies['@ohif/extension-default'], 'workspace:*');
  assert.equal(pkg.private, true);
  assert.equal(pkg.version, '9.9.9-beta.1');
  assert.equal(pkg.packageManager, undefined);
  assert.ok(!exists(dir, 'pnpm-workspace.yaml'));
  assert.ok(stdout.includes('under "modes"'), stdout);
});

test('--dir into a checkout extensions folder scaffolds in-tree, and says so', () => {
  const root = makeFakeCheckout();
  const stdout = scaffold(['dir-tree-ext', '-t', 'extension', '--yes', '--dir', 'extensions'], {
    cwd: root,
  });
  const dir = path.join(root, 'extensions', 'dir-tree-ext');
  assert.ok(fs.existsSync(dir));
  const pkg = readPkg(dir);
  assert.equal(pkg.peerDependencies['@ohif/core'], 'workspace:*', 'set up as an in-tree package');
  assert.equal(pkg.private, true);
  assert.ok(!exists(dir, '.npmrc'));
  assert.ok(stdout.includes('scaffolding in-tree, as with --in-tree'), stdout);
  assert.ok(stdout.includes('{ "packageName": "dir-tree-ext" }'), stdout);
});

test('--dir elsewhere, run from inside a checkout, creates its own package', () => {
  const root = makeFakeCheckout();
  const elsewhere = tmp();
  scaffold(['own-tree-ext', '-t', 'extension', '--yes', '--dir', elsewhere], { cwd: root });
  const pkg = readPkg(path.join(elsewhere, 'own-tree-ext'));
  assert.equal(pkg.peerDependencies['@ohif/core'], hostRange);
  assert.ok(exists(path.join(elsewhere, 'own-tree-ext'), '.npmrc'));
});

test('run from inside a checkout extensions folder without --dir, --yes scaffolds in-tree', () => {
  // The non-interactive path (agents, CI) never sees the in-tree prompt.
  const root = makeFakeCheckout();
  const stdout = scaffold(['cwd-tree-ext', '-t', 'extension', '--yes'], {
    cwd: path.join(root, 'extensions'),
  });
  const dir = path.join(root, 'extensions', 'cwd-tree-ext');
  const pkg = readPkg(dir);
  assert.equal(pkg.peerDependencies['@ohif/core'], 'workspace:*', 'set up as an in-tree package');
  assert.equal(pkg.private, true);
  assert.ok(!exists(dir, 'pnpm-workspace.yaml'));
  assert.ok(!exists(dir, '.npmrc'));
  assert.ok(stdout.includes('scaffolding in-tree, as with --in-tree'), stdout);
});

// ---------------------------------------------------------------------------
// Refusal cases (all must exit nonzero without scaffolding)
// ---------------------------------------------------------------------------

test('refusal: existing target directory', () => {
  const parent = tmp();
  fs.mkdirSync(path.join(parent, 'taken'));
  const result = run(['taken', '-t', 'extension', '--yes', '--dir', parent]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /already exists/);
  assert.ok(!fs.existsSync(path.join(parent, 'taken', 'package.json')));
});

test('refusal: unknown --modules value lists the allowed set', () => {
  const result = run(['x', '-t', 'extension', '--modules', 'bogus', '--yes', '--dir', tmp()]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown module\(s\): bogus/);
  assert.match(result.stderr, /viewport/);
});

test('refusal: --modules with --template mode', () => {
  const result = run(['x', '-t', 'mode', '--modules', 'viewport', '--yes', '--dir', tmp()]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /modes have no module selection/);
});

test('refusal: --in-tree outside an OHIF checkout', () => {
  const result = run(['x', '-t', 'extension', '--in-tree', '--yes'], { cwd: tmp() });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not inside an OHIF checkout/);
});

test("refusal: a checkout's or workspace's other section (a mode into extensions/)", () => {
  const root = makeFakeCheckout();
  const inCheckout = run(['wrong-mode', '-t', 'mode', '--yes', '--dir', 'extensions'], {
    cwd: root,
  });
  assert.notEqual(inCheckout.status, 0);
  assert.match(inCheckout.stderr, /a mode belongs in .*modes/);
  assert.ok(!fs.existsSync(path.join(root, 'extensions', 'wrong-mode')));

  const parent = tmp();
  scaffold(['wrong-ws', '-t', 'workspace', '--yes', '--dir', parent]);
  const wsDir = path.join(parent, 'wrong-ws');
  const manifestBefore = fs.readFileSync(path.join(wsDir, 'ohif.config.json'), 'utf8');
  const inWorkspace = run([
    'wrong-ext',
    '-t',
    'extension',
    '--yes',
    '--dir',
    path.join(wsDir, 'modes'),
  ]);
  assert.notEqual(inWorkspace.status, 0);
  assert.match(inWorkspace.stderr, /an extension belongs in .*extensions/);
  assert.ok(!fs.existsSync(path.join(wsDir, 'modes', 'wrong-ext')));
  assert.equal(fs.readFileSync(path.join(wsDir, 'ohif.config.json'), 'utf8'), manifestBefore);
});

test('refusal: --in-tree with a non-plugin template', () => {
  const result = run(['x', '-t', 'workspace', '--in-tree', '--yes'], {
    cwd: makeFakeCheckout(),
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--in-tree only applies to extension and mode/);
});

test('refusal: unknown template and invalid names', () => {
  for (const args of [
    ['x', '-t', 'plugin', '--yes', '--dir', tmp()],
    ['Bad_Name', '-t', 'extension', '--yes', '--dir', tmp()],
    ['x', '-t', 'extension', '--scope', 'acme', '--yes', '--dir', tmp()],
  ]) {
    const result = run(args);
    assert.notEqual(result.status, 0, args.join(' '));
  }
});

test('refusal: --yes without a name or template', () => {
  for (const args of [
    ['--yes', '-t', 'extension', '--dir', tmp()],
    ['x', '--yes', '--dir', tmp()],
  ]) {
    const result = run(args);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.match(result.stderr, /Missing required arguments/);
  }
});

// The plugin keywords mark installable extensions and modes: plugin doctor
// treats any installed package carrying one as a plugin to declare, and npm
// search lists it. create-ohif is a scaffolding tool, so it carries neither.
test('create-ohif itself does not carry the plugin keywords', () => {
  for (const keyword of ['ohif-extension', 'ohif-mode']) {
    assert.ok(!(selfPkg.keywords ?? []).includes(keyword), keyword);
  }
});

// Only a release bumps create-ohif's own version, so the copy in a checkout
// targets the checkout's version instead.
test("a checkout's copy targets the checkout's version; any other copy its own", () => {
  assert.equal(run(['--version']).stdout.trim(), checkoutPkg.version);

  const copyAt = packageDir => {
    fs.mkdirSync(path.join(packageDir, 'bin'), { recursive: true });
    fs.copyFileSync(bin, path.join(packageDir, 'bin', 'create-ohif.mjs'));
    fs.copyFileSync(
      new URL('../host-shared-majors.json', import.meta.url),
      path.join(packageDir, 'host-shared-majors.json')
    );
    fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ version: '9.9.9' }));
    return spawnSync(process.execPath, [path.join(packageDir, 'bin', 'create-ohif.mjs'), '--version'], {
      encoding: 'utf8',
    }).stdout.trim();
  };
  const checkout = tmp();
  fs.writeFileSync(path.join(checkout, 'pnpm-workspace.yaml'), "packages:\n  - 'platform/*'\n");
  fs.mkdirSync(path.join(checkout, 'platform', 'app'), { recursive: true });
  fs.writeFileSync(path.join(checkout, 'platform', 'app', 'pluginConfig.json'), '{}');
  fs.writeFileSync(path.join(checkout, 'package.json'), JSON.stringify({ version: '9.9.9-beta.1' }));
  assert.equal(copyAt(path.join(checkout, 'platform', 'create-ohif')), '9.9.9-beta.1');
  // The published package runs from pnpm's store, never from a checkout's platform/.
  assert.equal(copyAt(path.join(checkout, 'node_modules', 'create-ohif')), '9.9.9');
  assert.equal(copyAt(path.join(tmp(), 'create-ohif')), '9.9.9');
  // A checkout without a readable root package.json falls back to the copy's own.
  fs.rmSync(path.join(checkout, 'package.json'));
  assert.equal(copyAt(path.join(checkout, 'platform', 'create-ohif')), '9.9.9');
});

test('refusal: migrate needs a package.json at the target', () => {
  const result = run(['migrate', path.join(tmp(), 'nothing-here')]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /no package\.json/);
});
