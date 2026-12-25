const base = require('../../jest.config.base.js');
const pkg = require('./package');

module.exports = {
  ...base,
  displayName: pkg.name,
  setupFilesAfterEnv: ['<rootDir>/src/__tests__/globalSetup.js'],
  // Exercise the same source graph before and after building the SDK packages.
  moduleNameMapper: {
    ...base.moduleNameMapper,
    '^@ohif/core$': '<rootDir>/../core/src',
  },
};
