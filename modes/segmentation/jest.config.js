const base = require('../../jest.config.base.js');

module.exports = {
  ...base,
  moduleNameMapper: {
    ...base.moduleNameMapper,
    // `modes/<name>` and `extensions/<name>`, before the platform packages.
    '^@ohif/mode-([^/]+)$': '<rootDir>/../$1/src',
    '^@ohif/extension-([^/]+)$': '<rootDir>/../../extensions/$1/src',
    '@ohif/(.*)': '<rootDir>/../../platform/$1/src',
  },
};
