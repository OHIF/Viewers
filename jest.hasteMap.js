// Jest keeps one transform cache for each project, so a file that all projects load is
// transformed and written once for each of them. The output of jest.transform.js does not
// depend on the project. This class gives all projects one folder.
const jest = require.resolve('jest');
const core = require.resolve('@jest/core', { paths: [jest] });
const HasteMap = require(require.resolve('jest-haste-map', { paths: [core] })).default;

module.exports = class HasteMapWithOneTransformCache extends HasteMap {
  static getCacheFilePath(directory, id, ...extra) {
    const folder = id.startsWith('jest-transform-cache-') ? 'jest-transform-cache' : id;
    return super.getCacheFilePath(directory, folder, ...extra);
  }

  constructor(options) {
    super(options);
    this.givenOptions = options;
  }

  // Jest calls setupCachePath only for its own class.
  async build() {
    await this.setupCachePath(this.givenOptions);
    return super.build();
  }
};
