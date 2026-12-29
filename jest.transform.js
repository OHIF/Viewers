// The transform of the unit tests: swc for packages, Babel for the sources.
//
// A package in node_modules only needs its ES modules turned into CommonJS. swc does
// that about 25 times as fast as Babel with the test preset. A CommonJS file stays
// as it is.
//
// The sources go through Babel with babel.config.js, so that a test runs the output
// of the React Compiler.
const { createHash } = require('node:crypto');
const swc = require('@swc/core');
const babelJest = require('babel-jest').default;

const babel = babelJest.createTransformer();
const SWC_KEY = `1 ${swc.version} ${process.version}`;
// `libs/@cornerstonejs` is where a linked Cornerstone3D checkout lives.
const PACKAGE = /[\\/](?:node_modules|libs[\\/]@cornerstonejs)[\\/].+\.jsx?$/;
const ES_MODULE = /\b(?:import|export)\b/;

// All packages of the workspace share one babel.config.js. With the same root and no
// project config in the cache key, one output serves every project: see jest.hasteMap.js.
const forAnyProject = options => ({
  ...options,
  configString: '',
  config: { ...options.config, rootDir: __dirname, cwd: __dirname },
});

function transformPackage(source, filename) {
  if (!ES_MODULE.test(source)) {
    return { code: source };
  }
  const { code } = swc.transformSync(source, {
    filename,
    isModule: 'unknown',
    swcrc: false,
    configFile: false,
    sourceMaps: false,
    module: { type: 'commonjs' },
    jsc: { target: 'es2024', parser: { syntax: 'ecmascript' } },
  });
  // swc exports through getters that nothing can redefine. jest.spyOn on an export of
  // a package needs to redefine it.
  return {
    code: code.replace(/enumerable: true,(?=\s*get\b)/g, 'enumerable: true, configurable: true,'),
  };
}

module.exports = {
  canInstrument: true,
  getCacheKey(source, filename, options) {
    return PACKAGE.test(filename)
      ? createHash('sha1').update(SWC_KEY).update('\0').update(source).digest('hex')
      : babel.getCacheKey(source, filename, forAnyProject(options));
  },
  process(source, filename, options) {
    return PACKAGE.test(filename)
      ? transformPackage(source, filename)
      : babel.process(source, filename, forAnyProject(options));
  },
};
