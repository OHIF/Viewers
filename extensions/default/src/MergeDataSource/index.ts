import { DicomMetadataStore, IWebApiDataSource } from '@ohif/core';
import get from 'lodash.get';
import uniqBy from 'lodash.uniqby';
import {
  MergeConfig,
  CallForAllDataSourcesAsyncOptions,
  CallForAllDataSourcesOptions,
  CallForDefaultDataSourceOptions,
  CallByRetrieveAETitleOptions,
  MergeMap,
} from './types';

export const mergeMap: MergeMap = {
  'query.studies.search': {
    mergeKey: 'studyInstanceUid',
    tagFunc: x => x,
  },
  'query.series.search': {
    mergeKey: 'seriesInstanceUid',
    tagFunc: x => x,
  },
  /**
   * Records the data source of each series in the `DicomMetadataStore` series, as
   * `dataSourceName`. The first source in the configured order keeps the series: its
   * `{ metadata, start }` entry stays, and the entries of the later sources are removed, so
   * the instances of the series load from that source only. The value is not DICOM data,
   * so the DICOM `RetrieveAETitle` (0008,0054) keeps its own meaning.
   *
   * With lazy load, a source gives `{ metadata, start }[]`. Without lazy load, it gives
   * an object keyed by SeriesInstanceUID.
   */
  'retrieve.series.metadata': {
    mergeKey: 'metadata.SeriesInstanceUID',
    tagFunc: (results, sourceName) => {
      const list: any[] = Array.isArray(results) ? results : Object.values(results ?? {});
      for (const result of list) {
        const { StudyInstanceUID, SeriesInstanceUID } = result?.metadata ?? result ?? {};
        const series = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID);
        if (series && !series.dataSourceName) {
          series.dataSourceName = sourceName;
        }
      }
      return results;
    },
  },
};

/**
 * Gets the names of the merged data sources in the configured order: the default data
 * source first, then the `dataSourceNames` order. A source with no configuration is left out.
 */
const getOrderedSourceNames = (extensionManager, dataSourceNames, defaultDataSourceName) =>
  [defaultDataSourceName, ...dataSourceNames].filter(
    (name, index, names) =>
      names.indexOf(name) === index &&
      dataSourceNames.includes(name) &&
      !!extensionManager.dataSourceDefs[name]?.configuration
  );

/**
 * Calls all data sources asynchronously and merges the results.
 * @param {CallForAllDataSourcesAsyncOptions} options - The options for calling all data sources.
 * @param {string} options.path - The path to the function to be called on each data source.
 * @param {unknown[]} options.args - The arguments to be passed to the function.
 * @param {ExtensionManager} options.extensionManager - The extension manager.
 * @param {string[]} options.dataSourceNames - The names of the data sources to be called.
 * @param {string} options.defaultDataSourceName - The name of the default data source.
 * @returns {Promise<unknown[]>} - A promise that resolves to the merged data from all data sources.
 */
export const callForAllDataSourcesAsync = async ({
  mergeMap,
  path,
  args,
  extensionManager,
  dataSourceNames,
  defaultDataSourceName,
}: CallForAllDataSourcesAsyncOptions) => {
  const { mergeKey, tagFunc } = mergeMap[path] || { tagFunc: x => x };

  const sourceNames = getOrderedSourceNames(
    extensionManager,
    dataSourceNames,
    defaultDataSourceName
  );
  // An async function turns a synchronous throw into a rejection, so one bad source does
  // not stop the others.
  const settledResults = await Promise.allSettled(
    sourceNames.map(async sourceName => {
      const [dataSource] = extensionManager.getDataSources(sourceName);
      return get(dataSource, path).apply(dataSource, args);
    })
  );

  const mergedData = [];
  for (let i = 0; i < settledResults.length; i++) {
    const result = settledResults[i];
    const sourceName = sourceNames[i];

    if (result.status === 'fulfilled') {
      const taggedData = tagFunc(result.value, sourceName);
      mergedData.push(taggedData);
    } else {
      console.warn(`[MergeDataSource] ${path} from '${sourceName}' failed:`, result.reason);
    }
  }

  let results = [];
  if (mergeKey) {
    // An entry without the key (the object of a source without lazy load) is kept.
    results = uniqBy(mergedData.flat(), obj => get(obj, mergeKey) ?? obj);
  } else {
    results = mergedData.flat();
  }

  return results;
};

/**
 * Calls all data sources that match the provided names and merges their data.
 * @param options - The options for calling all data sources.
 * @param options.path - The path to the function to be called on each data source.
 * @param options.args - The arguments to be passed to the function.
 * @param options.extensionManager - The extension manager instance.
 * @param options.dataSourceNames - The names of the data sources to be called.
 * @param options.defaultDataSourceName - The name of the default data source.
 * @returns The merged data from all the matching data sources.
 */
export const callForAllDataSources = ({
  path,
  args,
  extensionManager,
  dataSourceNames,
  defaultDataSourceName,
}: CallForAllDataSourcesOptions) => {
  return getOrderedSourceNames(extensionManager, dataSourceNames, defaultDataSourceName)
    .map(sourceName => {
      const [dataSource] = extensionManager.getDataSources(sourceName);
      return get(dataSource, path).apply(dataSource, args);
    })
    .flat();
};

/**
 * Calls the default data source function specified by the given path with the provided arguments.
 * @param {CallForDefaultDataSourceOptions} options - The options for calling the default data source.
 * @param {string} options.path - The path to the function within the default data source.
 * @param {unknown[]} options.args - The arguments to pass to the function.
 * @param {string} options.defaultDataSourceName - The name of the default data source.
 * @param {ExtensionManager} options.extensionManager - The extension manager instance.
 * @returns {unknown} - The result of calling the default data source function.
 */
export const callForDefaultDataSource = ({
  path,
  args,
  defaultDataSourceName,
  extensionManager,
}: CallForDefaultDataSourceOptions) => {
  const [dataSource] = extensionManager.getDataSources(defaultDataSourceName);
  const func = get(dataSource, path);
  return func.apply(dataSource, args);
};

/**
 * Calls the data source that holds the series of the first argument: the
 * `dataSourceName` of the `DicomMetadataStore` series (see the
 * `retrieve.series.metadata` entry of `mergeMap`). The first argument is a display set,
 * an instance, or an object with an `instance` (as for `getImageIdsForInstance` and
 * `retrieve.prefetchInstanceFrames`). A series with no `dataSourceName`, or with a name
 * that is not a data source, uses the default data source. The DICOM `RetrieveAETitle`
 * does not select the data source. A data source that does not implement `path` returns
 * `undefined`.
 * @typedef {Object} CallByRetrieveAETitleOptions
 * @property {string} path - The path of the method to call on the data source.
 * @property {any[]} args - The arguments to pass to the method.
 * @property {string} defaultDataSourceName - The name of the default data source.
 * @property {ExtensionManager} extensionManager - The extension manager.
 */
export const callByRetrieveAETitle = ({
  path,
  args,
  defaultDataSourceName,
  extensionManager,
}: CallByRetrieveAETitleOptions) => {
  type SeriesRef = { StudyInstanceUID?: string; SeriesInstanceUID?: string };
  const [arg] = args as [(SeriesRef & { instance?: SeriesRef }) | undefined];
  const { StudyInstanceUID, SeriesInstanceUID } = arg?.instance ?? arg ?? {};
  const series = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID);
  const [dataSource] =
    (series?.dataSourceName && extensionManager.getDataSources(series.dataSourceName)) ||
    extensionManager.getDataSources(defaultDataSourceName);
  return get(dataSource, path)?.apply(dataSource, args);
};

function createMergeDataSourceApi(
  mergeConfig: MergeConfig,
  servicesManager: AppTypes.ServicesManager,
  extensionManager
) {
  const { seriesMerge } = mergeConfig;
  const { dataSourceNames, defaultDataSourceName } = seriesMerge;

  const implementation = {
    initialize: (...args: unknown[]) =>
      callForAllDataSources({
        path: 'initialize',
        args,
        extensionManager,
        dataSourceNames,
        defaultDataSourceName,
      }),
    query: {
      studies: {
        search: (...args: unknown[]) =>
          callForAllDataSourcesAsync({
            mergeMap,
            path: 'query.studies.search',
            args,
            extensionManager,
            dataSourceNames,
            defaultDataSourceName,
          }),
      },
      series: {
        search: (...args: unknown[]) =>
          callForAllDataSourcesAsync({
            mergeMap,
            path: 'query.series.search',
            args,
            extensionManager,
            dataSourceNames,
            defaultDataSourceName,
          }),
      },
      instances: {
        search: (...args: unknown[]) =>
          callForAllDataSourcesAsync({
            mergeMap,
            path: 'query.instances.search',
            args,
            extensionManager,
            dataSourceNames,
            defaultDataSourceName,
          }),
      },
    },
    retrieve: {
      getGetThumbnailSrc: (...args: unknown[]) =>
        callForDefaultDataSource({
          path: 'retrieve.getGetThumbnailSrc',
          args,
          defaultDataSourceName,
          extensionManager,
        }),
      bulkDataURI: (...args: unknown[]) =>
        callByRetrieveAETitle({
          path: 'retrieve.bulkDataURI',
          args,
          defaultDataSourceName,
          extensionManager,
        }),
      directURL: (...args: unknown[]) =>
        callForDefaultDataSource({
          path: 'retrieve.directURL',
          args,
          defaultDataSourceName,
          extensionManager,
        }),
      renderedURL: (...args: unknown[]) => {
        const [dataSource] = extensionManager.getDataSources(defaultDataSourceName);
        const renderedURL = get(dataSource, 'retrieve.renderedURL');

        if (renderedURL) {
          return renderedURL.apply(dataSource, args);
        }

        const directURL = get(dataSource, 'retrieve.directURL');

        if (!directURL) {
          return Promise.resolve({ url: null });
        }

        return Promise.resolve(directURL.apply(dataSource, [args[0]])).then(url => ({
          url: (url as string | undefined | null) || null,
        }));
      },
      // A JSON or local default data source has no client; microscopy then uses its fallback.
      getWadoDicomWebClient: () => {
        const [dataSource] = extensionManager.getDataSources(defaultDataSourceName) ?? [];
        return dataSource?.retrieve?.getWadoDicomWebClient?.();
      },
      prefetchInstanceFrames: (...args: unknown[]) =>
        callByRetrieveAETitle({
          path: 'retrieve.prefetchInstanceFrames',
          args,
          defaultDataSourceName,
          extensionManager,
        }),
      series: {
        metadata: (...args: unknown[]) =>
          callForAllDataSourcesAsync({
            mergeMap,
            path: 'retrieve.series.metadata',
            args,
            extensionManager,
            dataSourceNames,
            defaultDataSourceName,
          }),
      },
    },
    store: {
      dicom: (...args: unknown[]) =>
        callForDefaultDataSource({
          path: 'store.dicom',
          args,
          defaultDataSourceName,
          extensionManager,
        }),
    },
    deleteStudyMetadataPromise: (...args: unknown[]) =>
      callForAllDataSources({
        path: 'deleteStudyMetadataPromise',
        args,
        extensionManager,
        dataSourceNames,
        defaultDataSourceName,
      }),
    getImageIdsForDisplaySet: (...args: unknown[]) =>
      callByRetrieveAETitle({
        path: 'getImageIdsForDisplaySet',
        args,
        defaultDataSourceName,
        extensionManager,
      }),
    getImageIdsForInstance: (...args: unknown[]) =>
      callByRetrieveAETitle({
        path: 'getImageIdsForInstance',
        args,
        defaultDataSourceName,
        extensionManager,
      }),
    getStudyInstanceUIDs: (...args: unknown[]) =>
      callForAllDataSources({
        path: 'getStudyInstanceUIDs',
        args,
        extensionManager,
        dataSourceNames,
        defaultDataSourceName,
      }),
  };

  return IWebApiDataSource.create(implementation);
}

export { createMergeDataSourceApi };
