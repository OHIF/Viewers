// Plugin Contract v1 build config. Do not edit output.library or externals —
// they ARE the contract the host loads this bundle against.
const path = require('path');
const rspack = require('@rspack/core');
const pkg = require('../package.json');

let externals;
try {
  // In-tree (extensions/<name>/): prefer the monorepo canonical list.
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
  entry: path.resolve(__dirname, '../src/index.tsx'),
  output: {
    path: path.resolve(__dirname, '../dist'),
    filename: 'index.umd.js',
    // UMD global = window[pkg.name], holding the whole module: the extension
    // object as `default`, plus every named export, as a compiled-in plugin's
    // global does. The host registers `default`; another plugin can import the
    // named exports.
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
      {
        test: /\.css$/,
        // style-loader injects the compiled CSS as a <style> tag when this
        // bundle evaluates, so the styles load in every consumption mode:
        // bundled into the host build, loaded at runtime, or compiled from
        // source. Extracting to a separate index.css instead would leave the
        // stylesheet unloaded whenever the host bundles the prebuilt UMD.
        use: [
          'style-loader',
          { loader: 'css-loader', options: { importLoaders: 1 } },
          {
            loader: 'postcss-loader',
            options: {
              postcssOptions: {
                plugins: [require('tailwindcss')(path.resolve(__dirname, '../tailwind.config.js'))],
              },
            },
          },
        ],
      },
    ],
  },
  plugins: [new rspack.optimize.LimitChunkCountPlugin({ maxChunks: 1 })],
};
