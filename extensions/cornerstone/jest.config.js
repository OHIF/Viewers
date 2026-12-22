const base = require('../../jest.config.base.js');

module.exports = {
  ...base,
  moduleNameMapper: {
    // The package exports these two from `stateManagement`, so they must precede
    // the base mapping of the other `@cornerstonejs` subpaths.
    '^@cornerstonejs/tools/(annotation|segmentation)$':
      '<rootDir>/../../node_modules/@cornerstonejs/tools/dist/esm/stateManagement/$1',
    ...base.moduleNameMapper,
    // Deep imports already contain a `/src/` segment; map them as-is before the
    // catch-all below appends a second one (e.g. `@ohif/core/src/utils/x`
    // would otherwise resolve to `platform/core/src/utils/x/src`).
    '^@ohif/([^/]+)/src/(.*)$': '<rootDir>/../../platform/$1/src/$2',
    '^@ohif/extension-default$': '<rootDir>/../default/src',
    '@ohif/(.*)': '<rootDir>/../../platform/$1/src',
  },
  // rootDir: "../.."
  // testMatch: [
  //   //`<rootDir>/platform/${pack.name}/**/*.spec.js`
  //   "<rootDir>/platform/app/**/*.test.js"
  // ]
};
