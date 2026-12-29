// https://github.com/facebook/jest/issues/3613
// Yarn Doctor: `npx @yarnpkg/doctor .` -->
// '<rootDir>' warning:
// Strings should avoid referencing the node_modules directory (prefer require.resolve)

const path = require('path');

module.exports = {
  verbose: true,
  // roots: ['<rootDir>/src'],
  testMatch: ['<rootDir>/src/**/*.test.{js,jsx,ts,tsx}'],
  testPathIgnorePatterns: ['<rootDir>/node_modules/'],
  // jsdom with TextEncoder and TextDecoder, which dcmjs 1.0 needs when it loads.
  testEnvironment: path.join(__dirname, 'jest.environment.js'),
  moduleFileExtensions: ['js', 'jsx', 'ts', 'tsx'],
  haste: { hasteMapModulePath: path.join(__dirname, 'jest.hasteMap.js') },
  transform: {
    '^.+\\.[jt]sx?$': path.join(__dirname, 'jest.transform.js'),
  },
  transformIgnorePatterns: [],
  moduleNameMapper: {
    '\\.(jpg|jpeg|png|gif|eot|otf|webp|svg|ttf|woff|woff2|mp4|webm|wav|mp3|m4a|aac|oga)$':
      '<rootDir>/src/__mocks__/fileMock.js',
    '\\.(css|less)$': 'identity-obj-proxy',
    // One loglevel for OHIF, Cornerstone3D and dcmjs, as in .rspack/resolveConfig.js.
    '^loglevel$': '<rootDir>/../../node_modules/loglevel',
    '^@dcmjs-org/core$': '<rootDir>/../../node_modules/@dcmjs-org/core',
    // calculate-suv publishes under dist/ (not dist/esm), so map it explicitly
    // before package-specific catch-all @cornerstonejs mappings.
    '^@cornerstonejs/calculate-suv$': '<rootDir>/../../node_modules/@cornerstonejs/calculate-suv',
    '^@cornerstonejs/calculate-suv/(.*)$':
      '<rootDir>/../../node_modules/@cornerstonejs/calculate-suv/$1',
    '^@cornerstonejs/([^/]+)/(.*)$': '<rootDir>/../../node_modules/@cornerstonejs/$1/dist/esm/$2',
    '^@cornerstonejs/([^/]+)$': '<rootDir>/../../node_modules/@cornerstonejs/$1/dist/esm',
  },
  // Setup
  // setupFiles: ["jest-canvas-mock/lib/index.js"],
  // Coverage
  reporters: [
    'default',
    // Docs: https://www.npmjs.com/package/jest-junit
    [
      'jest-junit',
      {
        // CircleCI reads the file of a test from this. jest-junit compares with a string.
        addFileAttribute: 'true',
      },
    ],
  ],
  collectCoverage: false,
  collectCoverageFrom: [
    '<rootDir>/src/**/*.{js,jsx,ts,tsx}',
    '!<rootDir>/src/**/*.{spec,test}.{js,jsx,ts,tsx}',
    '!<rootDir>/src/**/*.d.ts',
    '!**/node_modules/**',
    '!**/__{tests,mocks,fixtures}__/**',
    '!<rootDir>/dist/**',
    // Generated from platform/app/pluginConfig.json.
    '!<rootDir>/src/pluginImports.js',
  ],
};
