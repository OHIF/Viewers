const base = require('../../jest.config.base.js');

module.exports = {
  ...base,
  moduleNameMapper: {
    ...base.moduleNameMapper,
    '^@ohif/extension-cornerstone$': '<rootDir>/../cornerstone/src',
    '^@ohif/(.*)$': '<rootDir>/../../platform/$1/src',
  },
};
