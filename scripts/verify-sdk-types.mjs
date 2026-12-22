// scripts/verify-sdk-types.mjs
//
// The consumer type check of the published SDK. It installs the packed SDK
// tarballs into a scratch project, as a plugin author's project holds them,
// and compiles the fixture of scripts/sdk-types-fixture with the TypeScript
// settings of the plugin template
// (platform/create-ohif/templates/extension/tsconfig.json).
//
// Three checks:
//
// 1. The fixture compiles with the template's settings. It imports the public
//    API from the package roots, values and types, and asserts types that must
//    not be `any`: the HostProps of a viewport, getViewportState, the services
//    an extension adds to AppTypes.
//
// 2. The negative control fails where it must, and only there. Each line of
//    the fixture's negative-control.ts that ends with `// error TS<code>` must
//    give that error. A package whose types fell back to `any` gives none.
//
// 3. Every published declaration must compile with skipLibCheck off. Its
//    imports must be declared in its package manifest and resolve to types.
//    This includes subpaths the fixture doesn't use, and side-effect imports
//    that TypeScript can otherwise ignore.
//
// The scratch project sees the packed SDK, its dependencies and the peers
// available to a plugin following the template's opt-in SDK instructions.
//
// verify-tarballs.mjs runs this check on the tarballs it verifies. It can also
// run alone, on a folder that pack-packages.mjs wrote:
//
//   node scripts/verify-sdk-types.mjs --tarballs <folder> [--keep]

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { loadTypeScript } from './build-declarations.mjs';

const scriptRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const FIXTURE_DIR = path.join(scriptRepoRoot, 'scripts', 'sdk-types-fixture');
export const TEMPLATE_DIR = path.join(
  scriptRepoRoot,
  'platform',
  'create-ohif',
  'templates',
  'extension'
);
export const NEGATIVE_CONTROL = 'negative-control.ts';

const EXPECTED_ERROR = /\/\/\s*error\s+TS(\d+)\s*$/;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function packageNameOf(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function link(target, linkPath) {
  const type = fs.statSync(target).isDirectory() ? 'junction' : 'file';
  fs.symlinkSync(target, linkPath, type);
}

/**
 * Builds the scratch project: node_modules with the extracted tarballs, the
 * consumer dependencies linked in, the template's tsconfig.json, and the
 * fixture's sources.
 */
export function createConsumerProject({ dir, tarballs, repoRoot, fixtureDir, templateDir }) {
  const nodeModules = path.join(dir, 'node_modules');
  fs.mkdirSync(nodeModules, { recursive: true });

  const extracted = new Map();
  tarballs.forEach((tarball, index) => {
    const unpackDir = path.join(dir, '.unpack', String(index));
    fs.mkdirSync(unpackDir, { recursive: true });
    const result = spawnSync('tar', ['-xzf', tarball.path, '-C', unpackDir], {
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    if (result.status !== 0) {
      throw new Error(`could not extract ${tarball.path}: ${(result.stderr || '').trim()}`);
    }
    const packageDir = path.join(nodeModules, ...tarball.name.split('/'));
    fs.mkdirSync(path.dirname(packageDir), { recursive: true });
    fs.renameSync(path.join(unpackDir, 'package'), packageDir);
    extracted.set(tarball.name, packageDir);
  });
  fs.rmSync(path.join(dir, '.unpack'), { recursive: true, force: true });

  // The template disables autoInstallPeers. Include only the template's
  // runtime/type dependencies and the explicit peers used for SDK types.
  const template = readJson(path.join(templateDir, 'package.json'));
  const available = new Set(
    Object.keys({ ...template.dependencies, ...template.devDependencies }).filter(
      name => name.startsWith('@types/') || name === 'react' || name === 'react-dom'
    )
  );
  const sdkPeers = new Set([
    '@cornerstonejs/core',
    '@cornerstonejs/metadata',
    '@cornerstonejs/tools',
    '@cornerstonejs/utils',
    // The fixture exercises @ohif/i18n as well as typed services.
    'i18next',
  ]);
  for (const packageDir of extracted.values()) {
    const manifest = readJson(path.join(packageDir, 'package.json'));
    for (const dependency of Object.keys(manifest.dependencies || {})) {
      available.add(dependency);
    }
    for (const peer of Object.keys(manifest.peerDependencies || {})) {
      if (sdkPeers.has(peer)) {
        available.add(peer);
      }
    }
  }
  for (const name of available) {
    if (extracted.has(name)) {
      continue;
    }
    if (name.startsWith('@ohif/')) {
      throw new Error(`the packed SDK is missing ${name}`);
    }
    const target = path.join(repoRoot, 'node_modules', name);
    if (!fs.existsSync(target)) {
      throw new Error(`the SDK fixture needs ${name}, which the workspace does not install`);
    }
    const destination = path.join(nodeModules, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    link(target, destination);
  }

  fs.copyFileSync(path.join(templateDir, 'tsconfig.json'), path.join(dir, 'tsconfig.json'));
  fs.cpSync(path.join(fixtureDir, 'src'), path.join(dir, 'src'), { recursive: true });
  return { extracted };
}

/** `{ line: code }` of the expected errors of a negative control file. */
export function expectedErrors(text) {
  const expected = new Map();
  text.split('\n').forEach((line, index) => {
    const match = EXPECTED_ERROR.exec(line);
    if (match) {
      expected.set(index + 1, Number(match[1]));
    }
  });
  return expected;
}

/**
 * Runs the three checks on the SDK tarballs.
 *
 * @param {object} options
 * @param {{ name: string, path: string }[]} options.tarballs The SDK tarballs.
 * @param {object} options.ts The TypeScript module.
 * @param {string} [options.repoRoot] Its node_modules provides the other packages.
 * @param {string} [options.fixtureDir]
 * @param {string} [options.templateDir]
 * @param {boolean} [options.keep] Keep the scratch project, to look into it.
 * @returns {{ failures: string[], summary: string, dir: string }}
 */
export function checkSdkConsumerTypes({
  tarballs,
  ts,
  repoRoot = scriptRepoRoot,
  fixtureDir = FIXTURE_DIR,
  templateDir = TEMPLATE_DIR,
  keep = false,
}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ohif-sdk-types-')));
  const failures = [];
  try {
    const { extracted } = createConsumerProject({
      dir,
      tarballs,
      repoRoot,
      fixtureDir,
      templateDir,
    });
    const realpath = file => (ts.sys.realpath ? ts.sys.realpath(file) : file);
    const relative = file => path.relative(dir, file).split(path.sep).join('/');
    const format = diagnostic => {
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n').split('\n')[0];
      if (!diagnostic.file) {
        return `TS${diagnostic.code}: ${message}`;
      }
      const { line } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
      return `${relative(realpath(diagnostic.file.fileName))}:${line + 1}: TS${diagnostic.code}: ${message}`;
    };

    const configPath = path.join(dir, 'tsconfig.json');
    const parsed = ts.getParsedCommandLineOfConfigFile(
      configPath,
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: diagnostic => {
          throw new Error(format(diagnostic));
        },
      }
    );
    for (const diagnostic of parsed.errors) {
      failures.push(`template tsconfig.json: ${format(diagnostic)}`);
    }

    // 1 and 2: the fixture, with the template's settings.
    const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
    const negativeFile = path.join(dir, 'src', NEGATIVE_CONTROL);
    const expected = fs.existsSync(negativeFile)
      ? expectedErrors(fs.readFileSync(negativeFile, 'utf8'))
      : new Map();
    if (!expected.size) {
      failures.push(`the fixture has no negative control (src/${NEGATIVE_CONTROL})`);
    }
    const seen = new Set();
    for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
      const file = diagnostic.file && realpath(diagnostic.file.fileName);
      if (file === negativeFile) {
        const { line } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
        if (expected.get(line + 1) === diagnostic.code) {
          seen.add(line + 1);
          continue;
        }
      }
      failures.push(`the fixture does not compile: ${format(diagnostic)}`);
    }
    for (const [line, code] of expected) {
      if (!seen.has(line)) {
        failures.push(
          `negative control: src/${NEGATIVE_CONTROL}:${line} gave no TS${code}. ` +
            'The type it checks is any, or the line no longer tests what it says.'
        );
      }
    }

    // Nothing comes from a node_modules above the scratch project: TypeScript
    // walks up to one, and the check would then test that, not the tarballs.
    const above = [];
    for (let parent = path.dirname(dir); ; parent = path.dirname(parent)) {
      const modules = path.join(parent, 'node_modules');
      if (fs.existsSync(modules)) {
        above.push(realpath(modules) + path.sep);
      }
      if (path.dirname(parent) === parent) {
        break;
      }
    }
    for (const sourceFile of program.getSourceFiles()) {
      const file = realpath(sourceFile.fileName);
      const modules = above.find(prefix => file.startsWith(prefix));
      if (modules) {
        failures.push(
          `the fixture loaded ${file}, from ${modules} above the scratch project: ` +
            'set TMPDIR to a folder with no node_modules above it'
        );
        break;
      }
    }

    // 3: the @ohif declarations, with skipLibCheck off.
    const published = [...extracted.values()].flatMap(packageDir =>
      ts.sys.readDirectory(path.join(packageDir, 'dist', 'types'), ['.d.ts', '.d.mts', '.d.cts'])
    );
    const strict = ts.createProgram({
      rootNames: [...parsed.fileNames, ...published],
      options: { ...parsed.options, skipLibCheck: false },
      oldProgram: program,
    });
    const owners = [...extracted].map(([name, packageDir]) => ({
      name,
      prefix: realpath(packageDir) + path.sep,
      manifest: readJson(path.join(packageDir, 'package.json')),
    }));
    let declarationFiles = 0;
    const undeclared = new Map();
    const resolutions = ts.createModuleResolutionCache(dir, file => file, parsed.options);
    for (const sourceFile of strict.getSourceFiles()) {
      const file = realpath(sourceFile.fileName);
      const owner = owners.find(candidate => file.startsWith(candidate.prefix));
      if (!owner) {
        continue;
      }
      declarationFiles += 1;
      for (const diagnostic of [
        ...strict.getSyntacticDiagnostics(sourceFile),
        ...strict.getSemanticDiagnostics(sourceFile),
      ]) {
        failures.push(`declaration error: ${format(diagnostic)}`);
      }
      const declared = new Set([
        owner.name,
        ...Object.keys(owner.manifest.dependencies || {}),
        ...Object.keys(owner.manifest.peerDependencies || {}),
        ...Object.keys(owner.manifest.optionalDependencies || {}),
      ]);
      const visit = node => {
        let specifier;
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specifier = node.moduleSpecifier.text;
        } else if (
          ts.isImportTypeNode(node) &&
          ts.isLiteralTypeNode(node.argument) &&
          ts.isStringLiteral(node.argument.literal)
        ) {
          specifier = node.argument.literal.text;
        } else if (
          ts.isImportEqualsDeclaration(node) &&
          ts.isExternalModuleReference(node.moduleReference) &&
          ts.isStringLiteral(node.moduleReference.expression)
        ) {
          specifier = node.moduleReference.expression.text;
        } else if (
          ts.isModuleDeclaration(node) &&
          ts.isStringLiteral(node.name) &&
          !node.name.text.includes('*')
        ) {
          specifier = node.name.text;
        }
        if (specifier && !specifier.startsWith('.') && !declared.has(packageNameOf(specifier))) {
          const key = `${owner.name} -> ${packageNameOf(specifier)}`;
          if (!undeclared.has(key)) {
            undeclared.set(key, relative(file));
          }
        }
        if (specifier) {
          const { resolvedModule } = ts.resolveModuleName(
            specifier,
            file,
            parsed.options,
            ts.sys,
            resolutions
          );
          if (!resolvedModule || !/\.d\.(?:m|c)?ts$/.test(resolvedModule.resolvedFileName)) {
            failures.push(
              `declaration error: ${relative(file)} cannot resolve '${specifier}' to a declaration`
            );
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
      for (const directive of sourceFile.typeReferenceDirectives) {
        failures.push(
          `declaration error: ${relative(file)} references the global types of '${directive.fileName}'`
        );
      }
    }
    for (const [key, example] of undeclared) {
      const [name, dependency] = key.split(' -> ');
      failures.push(
        `undeclared dependency: the declarations of ${name} import '${dependency}' (as in ` +
          `${example}), which its package.json does not declare. A consumer without it reads ` +
          'those types as any.'
      );
    }
    if (!declarationFiles) {
      failures.push('no @ohif declarations were found');
    }

    const summary =
      `consumer type check: ${parsed.fileNames.length} fixture files compile with the template's ` +
      `tsconfig.json; the negative control gave its ${expected.size} errors; ` +
      `${declarationFiles} declaration files of ${owners.length} packages hold with skipLibCheck off`;
    return { failures, summary, dir };
  } finally {
    if (!keep) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

function main() {
  const { values } = parseArgs({
    options: { tarballs: { type: 'string' }, keep: { type: 'boolean' } },
  });
  if (!values.tarballs) {
    throw new Error('Name the folder pack-packages.mjs wrote: --tarballs <folder>');
  }
  const require = createRequire(path.join(scriptRepoRoot, 'package.json'));
  const { publishedSdkPackages } = require('./.rspack/pluginExternals.js');
  const list = readJson(path.join(values.tarballs, 'tarball-list.json'));
  const tarballs = list.packages
    .filter(pkg => publishedSdkPackages.includes(pkg.name))
    .map(pkg => ({ name: pkg.name, path: path.join(values.tarballs, pkg.file) }));
  const result = checkSdkConsumerTypes({
    tarballs,
    ts: loadTypeScript(),
    keep: Boolean(values.keep),
  });
  if (values.keep) {
    console.log(`The scratch project is kept in ${result.dir}`);
  }
  if (result.failures.length) {
    console.error(`${result.failures.length} consumer type failure(s):`);
    for (const failure of result.failures) {
      console.error(`  FAIL ${failure}`);
    }
    process.exit(1);
  }
  console.log(result.summary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`verify-sdk-types: ${error.message}`);
    process.exit(1);
  }
}
