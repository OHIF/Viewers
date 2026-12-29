import { DicomMetadataStore, IWebApiDataSource, derivedDisplaySets } from '@ohif/core';
import { checkDataSourceSession, dataSourceSignal } from '../dataSourceSession';
import get from 'lodash.get';
import uniqBy from 'lodash.uniqby';
import {
  MergeConfig,
  CallForAllDataSourcesAsyncOptions,
  CallForAllDataSourcesOptions,
  CallForDefaultDataSourceOptions,
  CallForSeriesOptions,
  MergeMap,
} from './types';

type SeriesRef = { StudyInstanceUID?: string; SeriesInstanceUID?: string };

/** A series that a data source has not delivered yet: `start` delivers its instances. */
type SeriesRequest = {
  metadata?: SeriesRef;
  instancesInStore?: boolean;
  start: () => Promise<unknown>;
};
type SeriesOptions = {
  returnPromises?: boolean;
  madeInClient?: boolean;
  signal?: AbortSignal;
  deferSeriesMetadata?: boolean;
};

const isSeriesRequest = (value: unknown): value is SeriesRequest =>
  typeof (value as SeriesRequest | undefined)?.start === 'function';

/** The data source of a series, as `dataSourceName` of its `DicomMetadataStore` series. */
const getSeriesOwner = ({ StudyInstanceUID, SeriesInstanceUID }: SeriesRef = {}) =>
  (
    DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID) as
      | { dataSourceName?: string }
      | undefined
  )?.dataSourceName;

/**
 * Records `sourceName` as the data source of a series that has none yet. The value is
 * not DICOM data, so the DICOM `RetrieveAETitle` (0008,0054) keeps its own meaning.
 */
const recordSeriesDataSource = (
  { StudyInstanceUID, SeriesInstanceUID }: SeriesRef = {},
  sourceName: string
) => {
  const series = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID) as
    | { dataSourceName?: string }
    | undefined;
  if (series && !series.dataSourceName) {
    series.dataSourceName = sourceName;
  }
};

export const mergeMap: MergeMap = {
  'query.studies.search': {
    mergeKey: 'studyInstanceUid',
    tagFunc: x => x,
  },
  'query.series.search': {
    mergeKey: 'seriesInstanceUid',
    tagFunc: x => x,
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
      // A source that answers with nothing adds nothing.
      if (taggedData !== undefined && taggedData !== null) {
        mergedData.push(taggedData);
      }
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
 * The `retrieve.series.metadata` of the merge: the series of a study from all its data
 * sources, each series from one data source.
 *
 * Members defer summaries as well as instances. Otherwise a losing source can overwrite
 * a selected series' metadata or trigger subscribers before the owner is known.
 * Previously delivered series (including local files already in the store) keep their
 * owner. For new series the default source wins, then the configured member order.
 * A legacy source that delivers eagerly can still identify its own stored series.
 *
 * With `returnPromises: true`, the answer is the kept requests. Otherwise the merge starts
 * each kept request once, and gives the summaries of the series once they are delivered.
 */
export const retrieveSeriesMetadata = async ({
  args,
  extensionManager,
  dataSourceNames,
  defaultDataSourceName,
}: Omit<CallForAllDataSourcesOptions, 'path'>) => {
  const [options] = args as [SeriesOptions | undefined];
  const session = dataSourceSignal();
  const sourceNames = getOrderedSourceNames(
    extensionManager,
    dataSourceNames,
    defaultDataSourceName
  );
  const answers = await Promise.allSettled(
    sourceNames.map(async sourceName => {
      const [dataSource] = extensionManager.getDataSources(sourceName);
      return dataSource.retrieve.series.metadata({
        ...options,
        returnPromises: true,
        deferSeriesMetadata: true,
      });
    })
  );

  checkDataSourceSession(session);
  if (options?.signal) {
    checkDataSourceSession(options.signal);
  }

  // The requests of each series, in the configured order of their data sources.
  const candidates = new Map<unknown, { sourceName: string; request: SeriesRequest }[]>();
  const delivered: SeriesRef[] = [];
  answers.forEach((answer, index) => {
    const sourceName = sourceNames[index];
    if (answer.status === 'rejected') {
      console.warn(
        `[MergeDataSource] retrieve.series.metadata from '${sourceName}' failed:`,
        answer.reason
      );
      return;
    }
    const { value } = answer;
    const items: unknown[] = Array.isArray(value)
      ? value
      : value && typeof value === 'object'
        ? Object.values(value)
        : [];
    for (const item of items) {
      if (isSeriesRequest(item)) {
        const key = item.metadata?.SeriesInstanceUID ?? item;
        candidates.set(key, [...(candidates.get(key) ?? []), { sourceName, request: item }]);
      } else if (item && typeof item === 'object') {
        const summary = ((item as { metadata?: SeriesRef }).metadata ?? item) as SeriesRef;
        recordSeriesDataSource(summary, sourceName);
        delivered.push(summary);
      }
    }
  });

  const requests: SeriesRequest[] = [];
  const summaries: (SeriesRef & { dataSourceName: string })[] = [];
  for (const list of candidates.values()) {
    const owner = getSeriesOwner(list[0].request.metadata);
    const selected = owner
      ? list.find(candidate => candidate.sourceName === owner)
      : (list.find(({ request }) => request.instancesInStore) ?? list[0]);
    if (!selected) {
      // Do not mix a new server's instances with the original owner's study.
      continue;
    }
    const { request, sourceName } = selected;
    requests.push(request);
    if (request.metadata?.StudyInstanceUID && request.metadata.SeriesInstanceUID) {
      summaries.push({ ...request.metadata, dataSourceName: sourceName });
    }
  }
  if (summaries.length && !options?.deferSeriesMetadata) {
    DicomMetadataStore.addSeriesMetadata(summaries, options?.madeInClient);
  }

  if (options?.returnPromises) {
    return requests;
  }

  const starts = await Promise.allSettled(requests.map(async request => request.start()));
  starts.forEach(start => {
    if (start.status === 'rejected') {
      console.warn('[MergeDataSource] a series could not be delivered:', start.reason);
    }
  });
  return [...requests.map(({ metadata }) => metadata), ...delivered];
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
 * The data source that holds the series of `arg`: the `dataSourceName` of the
 * `DicomMetadataStore` series (see `retrieveSeriesMetadata`). `arg` is a display set, an
 * instance, or an object with an `instance`. Only a series of no known data source, or no
 * series, has the default data source. A series whose data source is not one of the app
 * has none: the default can be another server. The DICOM `RetrieveAETitle` does not select
 * the data source.
 */
const getSeriesDataSource = (
  arg: unknown,
  { defaultDataSourceName, extensionManager }: Omit<CallForSeriesOptions, 'path' | 'args'>
) => {
  const ref = arg as (SeriesRef & { instance?: SeriesRef }) | undefined;
  const owner = getSeriesOwner(ref?.instance ?? ref ?? {});
  return extensionManager.getDataSources(owner || defaultDataSourceName)?.[0];
};

/**
 * Calls the data source that holds the series of the first argument (see
 * `getSeriesDataSource`), as for `getImageIdsForInstance`, `retrieve.directURL` or
 * `retrieve.getGetThumbnailSrc`. The method runs on the object that holds it, as
 * `dataSource.retrieve.directURL(params)` does: the DICOMweb thumbnail getter reads the
 * other `retrieve` methods from `this`. When that data source is not there, or does not
 * implement `path`, it returns `undefined`; no other data source is asked.
 */
export const callForSeries = ({ path, args, ...options }: CallForSeriesOptions) => {
  const dataSource = getSeriesDataSource(args[0], options);
  const dot = path.lastIndexOf('.');
  const holder = dot === -1 ? dataSource : get(dataSource, path.slice(0, dot));
  return holder?.[path.slice(dot + 1)]?.apply(holder, args);
};

function createMergeDataSourceApi(
  mergeConfig: MergeConfig,
  servicesManager: AppTypes.ServicesManager,
  extensionManager
) {
  const { seriesMerge } = mergeConfig;
  const { dataSourceNames, defaultDataSourceName } = seriesMerge;

  const implementation = {
    // Waits for every data source: the DICOM JSON and proxy data sources fetch their
    // configuration here. A data source that fails does not stop the others.
    initialize: (...args: unknown[]) =>
      callForAllDataSourcesAsync({
        mergeMap,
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
    // The thumbnail getter, the URLs and the DICOMweb client of an instance come from the
    // data source of its series. When that data source has none, there is none: a local
    // or DICOM JSON data source has no thumbnail getter and no client.
    retrieve: {
      getGetThumbnailSrc: (...args: unknown[]) =>
        callForSeries({
          path: 'retrieve.getGetThumbnailSrc',
          args,
          defaultDataSourceName,
          extensionManager,
        }),
      bulkDataURI: (...args: unknown[]) =>
        callForSeries({
          path: 'retrieve.bulkDataURI',
          args,
          defaultDataSourceName,
          extensionManager,
        }),
      directURL: (...args: unknown[]) =>
        callForSeries({
          path: 'retrieve.directURL',
          args,
          defaultDataSourceName,
          extensionManager,
        }),
      /**
       * The `renderedURL` of the data source of the series, with its own authorization,
       * signal and `revoke`. A data source with only `directURL` gives its URL without a
       * `revoke`: the URL stays its own.
       */
      renderedURL: (...args: unknown[]) => {
        const [params, options] = args as [unknown, { signal?: AbortSignal } | undefined];
        const dataSource = getSeriesDataSource(params, {
          defaultDataSourceName,
          extensionManager,
        });
        const retrieve = dataSource?.retrieve;

        if (typeof retrieve?.renderedURL === 'function') {
          return retrieve.renderedURL(...args);
        }

        if (typeof retrieve?.directURL !== 'function' || options?.signal?.aborted) {
          return Promise.resolve({ url: null });
        }

        return Promise.resolve(retrieve.directURL(params)).then(url => ({
          url: (url as string | undefined | null) || null,
        }));
      },
      // Without an instance, the client of the default data source.
      getWadoDicomWebClient: (...args: unknown[]) =>
        callForSeries({
          path: 'retrieve.getWadoDicomWebClient',
          args,
          defaultDataSourceName,
          extensionManager,
        }),
      prefetchInstanceFrames: (...args: unknown[]) =>
        callForSeries({
          path: 'retrieve.prefetchInstanceFrames',
          args,
          defaultDataSourceName,
          extensionManager,
        }),
      /**
       * The Part 10 object of `request.instance`, from the data source of its series, with
       * its own authorization and signal. When that data source is not there, or has no
       * `retrieve.part10`, the answer is a rejection; no other data source is asked.
       */
      part10: async (request: { instance: SeriesRef; signal?: AbortSignal }) => {
        derivedDisplaySets.throwIfAborted(request?.signal);
        const pending: Promise<ArrayBuffer> | undefined = callForSeries({
          path: 'retrieve.part10',
          args: [request],
          defaultDataSourceName,
          extensionManager,
        });
        if (!pending) {
          throw new Error(
            'The data source of this instance is not available, or does not retrieve Part 10 objects'
          );
        }
        return pending;
      },
      series: {
        metadata: (...args: unknown[]) =>
          retrieveSeriesMetadata({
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
      callForSeries({
        path: 'getImageIdsForDisplaySet',
        args,
        defaultDataSourceName,
        extensionManager,
      }),
    getImageIdsForInstance: (...args: unknown[]) =>
      callForSeries({
        path: 'getImageIdsForInstance',
        args,
        defaultDataSourceName,
        extensionManager,
      }),
    // Each study once: the local data source names the studies of the URL that it has,
    // and the route loads every study of the list.
    getStudyInstanceUIDs: (...args: unknown[]) => {
      const uids: unknown[] = callForAllDataSources({
        path: 'getStudyInstanceUIDs',
        args,
        extensionManager,
        dataSourceNames,
        defaultDataSourceName,
      });
      const named = uids.filter((uid, index) => uid && uids.indexOf(uid) === index);
      // When no data source names a study, the answer stays as the data sources gave it.
      return named.length ? named : uids;
    },
  };

  return IWebApiDataSource.create(implementation);
}

export { createMergeDataSourceApi };
