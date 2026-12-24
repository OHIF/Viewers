const base = require('../../jest.config.base.js');

module.exports = {
  ...base,
  moduleNameMapper: {
    ...base.moduleNameMapper,
    // Deep imports already name `src`, so they must be matched before the
    // catch-all below appends a second one.
    '^@ohif/([^/]+)/src/(.*)$': '<rootDir>/../../platform/$1/src/$2',
    '^@ohif/extension-cornerstone$': '<rootDir>/src/__tests__/cornerstoneExtension.ts',
    // The extensions this one imports resolve to their sources, so that a
    // test can mock them.
    '^@ohif/extension-([^/]+)$': '<rootDir>/../$1/src',
    '@ohif/(.*)': '<rootDir>/../../platform/$1/src',
  },
};
