const base = require('../../jest.config.base.js');

module.exports = {
  ...base,
  moduleNameMapper: {
    ...base.moduleNameMapper,
    // An extension package is `extensions/<name>`; the platform packages are
    // `platform/<name>`. Deep imports already name `src`, so they are matched
    // before the catch-alls append a second one.
    '^@ohif/extension-([^/]+)/src/(.*)$': '<rootDir>/../$1/src/$2',
    '^@ohif/extension-([^/]+)$': '<rootDir>/../$1/src',
    '^@ohif/([^/]+)/src/(.*)$': '<rootDir>/../../platform/$1/src/$2',
    '@ohif/(.*)': '<rootDir>/../../platform/$1/src',
  },
};
