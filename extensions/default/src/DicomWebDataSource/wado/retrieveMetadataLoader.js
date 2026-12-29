/**
 * Class to define inheritance of load retrieve strategy.
 * The process can be async load (lazy) or sync load
 *
 * There are methods that must be implemented at consumer level
 * To retrieve study call execLoad
 */
export default class RetrieveMetadataLoader {
  /**
   * @constructor
   * @param {Object} client The dicomweb-client.
   * @param {string} studyInstanceUID Study instance UID to retrieve
   * @param {Object} [filters] - Object containing filters to be applied on retrieve metadata process
   * @param {string} [filters.seriesInstanceUID] - series instance uid to filter results against
   * @param {Object} [sortCriteria] - Custom sort criteria used for series
   * @param {Function} [sortFunction] - Custom sort function for series
   */
  constructor(
    client,
    studyInstanceUID,
    filters = {},
    sortCriteria = undefined,
    sortFunction = undefined
  ) {
    this.client = client;
    this.studyInstanceUID = studyInstanceUID;
    this.filters = filters;
    this.sortCriteria = sortCriteria;
    this.sortFunction = sortFunction;
  }

  async execLoad() {
    const preLoadData = await this.preLoad();
    const loadData = await this.load(preLoadData);
    const postLoadData = await this.posLoad(loadData);
    return postLoadData;
  }

  /**
   * It iterates over given loaders running each one. Loaders parameters must be bind when getting it.
   * @param {Iterable<() => Promise<unknown[]>>} loaders - retrieval strategies in order of preference.
   */
  async runLoaders(loaders) {
    let result;
    for (const loader of loaders) {
      result = await loader();
      if (result && result.length) {
        break; // closes iterator in case data is retrieved successfully
      }
    }

    if (!result) {
      throw new Error('RetrieveMetadataLoader failed');
    }

    return result;
  }

  // Implemented by the synchronous and lazy loading strategies.
  async configLoad() {}
  async preLoad() {}
  /** @returns {Promise<unknown>} Data passed to the strategy’s posLoad. */
  async load(preLoadData) {
    throw new Error('A metadata loader must implement load');
  }
  /** @returns {Promise<unknown>} The result of the retrieval strategy. */
  async posLoad(loadData) {
    throw new Error('A metadata loader must implement posLoad');
  }
}
