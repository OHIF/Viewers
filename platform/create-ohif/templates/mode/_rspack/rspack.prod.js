// Plugin Contract v1 build config. Do not edit output.library or externals —
// they ARE the contract the host loads this bundle against.
const path = require('path');
const rspack = require('@rspack/core');
const pkg = require('../package.json');

let externals;
try {
  // In-tree (modes/<name>/): prefer the monorepo canonical list.
  externals = require('../../../.rspack/pluginExternals.js');
} catch {
  externals = require('./pluginExternals.js');
}

// The loaded bundle reads each external from window[<import path>], and the
// host sets those globals by package name (react/jsx-runtime is the one
// subpath). An external subpath such as '@cornerstonejs/core/utilities' would
// be undefined in the viewer, so the build stops on one. Type-only imports
// are erased before this check.
function hostGlobalsOnly({ request }, callback) {
  const external = externals.some(entry =>
    typeof entry === 'string' ? entry === request : entry.test(request)
  );
  if (!external || externals.includes(request) || /^(@[^/]+\/)?[^/]+$/.test(request)) {
    return callback();
  }
  const bare = request
    .split('/')
    .slice(0, request.startsWith('@') ? 2 : 1)
    .join('/');
  const error = new Error(
    `"${request}" would be undefined in the viewer: a runtime plugin gets host packages by ` +
      `package name only. Import from "${bare}" instead, or use \`import type\` for types ` +
      `(AGENTS.md lists the packages the host shares).`
  );
  error.stack = error.message; // the whole report; rspack names the importing file
  callback(error);
}

const isProd = process.env.NODE_ENV === 'production';

module.exports = {
  mode: isProd ? 'production' : 'development',
  devtool: 'source-map',
  entry: path.resolve(__dirname, '../src/index.ts'),
  output: {
    path: path.resolve(__dirname, '../dist'),
    filename: 'index.umd.js',
    // UMD global = window[pkg.name], holding the whole module: the mode
    // object as `default`, plus every named export, as a compiled-in plugin's
    // global does. The host registers `default`.
    library: { name: pkg.name, type: 'umd' },
    globalObject: "typeof self !== 'undefined' ? self : this",
    clean: true,
  },
  externals: [hostGlobalsOnly, ...externals],
  resolve: { extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'] },
  module: {
    rules: [
      {
        test: /\.[jt]sx?$/,
        exclude: /node_modules/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic' } },
          },
        },
      },
    ],
  },
  plugins: [new rspack.optimize.LimitChunkCountPlugin({ maxChunks: 1 })],
};
