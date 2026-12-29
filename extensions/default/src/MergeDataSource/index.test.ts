import { endDataSourceSession } from '../dataSourceSession';
import { DicomMetadataStore, IWebApiDataSource } from '@ohif/core';
import {
  mergeMap,
  callForAllDataSourcesAsync,
  callForAllDataSources,
  callForDefaultDataSource,
  callForSeries,
  createMergeDataSourceApi,
} from './index';

// By hand: Jest would load the whole package, with Cornerstone3D and vtk.js, to make these mocks.
jest.mock('@ohif/core', () => ({
  DicomMetadataStore: {
    getSeries: jest.fn(),
    addSeriesMetadata: jest.fn(),
    endSession: jest.fn(),
  },
  IWebApiDataSource: { create: jest.fn() },
  derivedDisplaySets: { throwIfAborted: jest.fn() },
}));

/** Those types aren't exported by their respective modules, thus defined here */
type DataSourceDefinition = {
  sourceName: string;
  configuration: object;
};
type SeriesData = Record<string, unknown>;
type DataSourceAndSeriesMap = Record<string, SeriesData>;
type DisplaySet = {
  StudyInstanceUID: string;
  SeriesInstanceUID: string;
};
type DataSourceAndDSMap = Record<string, { displaySet: DisplaySet }>;
type QuerySeriesSearchMock = jest.Mock<Promise<SeriesData[]>, []>;
type GetImageIdsForInstanceFn = () => string[];
type DataSourceInstance = {
  [key: string]: QuerySeriesSearchMock | GetImageIdsForInstanceFn;
};

describe('MergeDataSource', () => {
  let path: string, pathSync: string;

  let extensionManager: {
      dataSourceDefs: Record<string, DataSourceDefinition>;
      getDataSources: jest.Mock<DataSourceInstance[], [string]>;
    },
    series1: SeriesData,
    series2: SeriesData,
    series3: SeriesData,
    mergeKey: string,
    dataSourceAndSeriesMap: DataSourceAndSeriesMap,
    dataSourceAndUIDsMap: Record<string, string[]>,
    dataSourceAndDSMap: DataSourceAndDSMap;

  beforeAll(() => {
    path = 'query.series.search';
    pathSync = 'getImageIdsForInstance';
    mergeKey = 'seriesInstanceUid';
    series1 = { [mergeKey]: '123' };
    series2 = { [mergeKey]: '234' };
    series3 = { [mergeKey]: '345' };
    dataSourceAndSeriesMap = {
      dataSource1: series1,
      dataSource2: series2,
      dataSource3: series3,
    };
    dataSourceAndUIDsMap = {
      dataSource1: ['123'],
      dataSource2: ['234'],
      dataSource3: ['345'],
    };
    dataSourceAndDSMap = {
      dataSource1: {
        displaySet: {
          StudyInstanceUID: '123',
          SeriesInstanceUID: '123',
        },
      },
      dataSource2: {
        displaySet: {
          StudyInstanceUID: '234',
          SeriesInstanceUID: '234',
        },
      },
      dataSource3: {
        displaySet: {
          StudyInstanceUID: '345',
          SeriesInstanceUID: '345',
        },
      },
    };
    extensionManager = {
      dataSourceDefs: {
        dataSource1: {
          sourceName: 'dataSource1',
          configuration: {},
        },
        dataSource2: {
          sourceName: 'dataSource2',
          configuration: {},
        },
        dataSource3: {
          sourceName: 'dataSource3',
          configuration: {},
        },
      },
      getDataSources: jest.fn(dataSourceName => [
        {
          [path]: jest.fn().mockResolvedValue([dataSourceAndSeriesMap[dataSourceName]]),
        },
      ]),
    };
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('callForAllDataSourcesAsync', () => {
    it('should call the correct functions and return the merged data', async () => {
      /** Arrange */
      extensionManager.getDataSources = jest.fn(dataSourceName => [
        {
          [path]: jest.fn().mockResolvedValue([dataSourceAndSeriesMap[dataSourceName]]),
        },
      ]);

      /** Act */
      const data = await callForAllDataSourcesAsync({
        mergeMap,
        path,
        args: [],
        extensionManager: extensionManager as any,
        dataSourceNames: ['dataSource1', 'dataSource2'],
        defaultDataSourceName: 'dataSource1',
      });

      /** Assert */
      expect(extensionManager.getDataSources).toHaveBeenCalledTimes(2);
      expect(extensionManager.getDataSources).toHaveBeenCalledWith('dataSource1');
      expect(extensionManager.getDataSources).toHaveBeenCalledWith('dataSource2');
      expect(data).toEqual([series1, series2]);
    });

    it('keeps the results of the other sources when one source fails', async () => {
      extensionManager.getDataSources = jest.fn(dataSourceName => [
        {
          [path]:
            dataSourceName === 'dataSource1'
              ? jest.fn(() => {
                  throw new Error('down');
                })
              : jest.fn().mockResolvedValue([dataSourceAndSeriesMap[dataSourceName]]),
        },
      ]);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

      const data = await callForAllDataSourcesAsync({
        mergeMap,
        path,
        args: [],
        extensionManager: extensionManager as any,
        dataSourceNames: ['dataSource1', 'dataSource2'],
        defaultDataSourceName: 'dataSource1',
      });

      expect(data).toEqual([series2]);
      warn.mockRestore();
    });

    it('adds nothing for a source that answers with nothing', async () => {
      // The local and DICOM JSON data sources give their series as events.
      const answers = { dataSource1: [series1], dataSource2: undefined, dataSource3: null };
      extensionManager.getDataSources = jest.fn(dataSourceName => [
        { [path]: jest.fn().mockResolvedValue(answers[dataSourceName]) },
      ]);

      const data = await callForAllDataSourcesAsync({
        mergeMap,
        path,
        args: [],
        extensionManager: extensionManager as any,
        dataSourceNames: ['dataSource1', 'dataSource2', 'dataSource3'],
        defaultDataSourceName: 'dataSource1',
      });

      expect(data).toEqual([series1]);
    });
  });

  describe('retrieve.series.metadata', () => {
    type Store = Record<string, { SeriesInstanceUID: string; dataSourceName?: string }>;
    let store: Store;

    beforeEach(() => {
      store = {
        a: { SeriesInstanceUID: 'a' },
        b: { SeriesInstanceUID: 'b' },
        c: { SeriesInstanceUID: 'c' },
      };
      (DicomMetadataStore.getSeries as jest.Mock).mockImplementation(
        (_study, series) => store[series]
      );
      (DicomMetadataStore.addSeriesMetadata as jest.Mock).mockImplementation(summaries => {
        for (const summary of summaries) {
          Object.assign(store[summary.SeriesInstanceUID], summary);
        }
      });
      (IWebApiDataSource.create as jest.Mock).mockImplementation(impl => impl);
    });

    afterEach(() => {
      (DicomMetadataStore.getSeries as jest.Mock).mockReset();
      (IWebApiDataSource.create as jest.Mock).mockReset();
    });

    /** A series that a data source has not delivered yet. */
    const request = (SeriesInstanceUID: string) => ({
      metadata: { StudyInstanceUID: 's', SeriesInstanceUID },
      start: jest.fn(async () => SeriesInstanceUID),
    });

    /**
     * The merge of `answers`, each the `retrieve.series.metadata` of a data source, in
     * the configured order `dataSourceNames` (default: the order of `answers`).
     */
    const mergeOf = (
      answers: Record<string, (options: object) => unknown>,
      dataSourceNames = Object.keys(answers),
      defaultDataSourceName = dataSourceNames[0]
    ) => {
      const sources = Object.fromEntries(
        Object.entries(answers).map(([name, metadata]) => [
          name,
          { retrieve: { series: { metadata: jest.fn(metadata) } } },
        ])
      );
      const api = createMergeDataSourceApi(
        { seriesMerge: { dataSourceNames, defaultDataSourceName } },
        undefined,
        {
          dataSourceDefs: Object.fromEntries(
            dataSourceNames.map(name => [name, { configuration: {} }])
          ),
          getDataSources: (name: string) => [sources[name]],
        }
      );
      return { api, sources };
    };

    it('gives a series to the first configured source that has it, and keeps only its request', async () => {
      const [a1, b1, b2] = [request('a'), request('b'), request('b')];
      const { api, sources } = mergeOf(
        {
          // The default source answers last, but it is first in the configured order.
          dataSource1: () => new Promise(resolve => setTimeout(() => resolve([a1, b1]), 5)),
          dataSource2: async () => [b2],
          // A source without lazy load delivered its instances, and gives an object keyed
          // by SeriesInstanceUID.
          dataSource3: async () => ({ c: { StudyInstanceUID: 's', SeriesInstanceUID: 'c' } }),
        },
        ['dataSource3', 'dataSource2', 'dataSource1'],
        'dataSource1'
      );

      const requests = await api.retrieve.series.metadata({
        StudyInstanceUID: 's',
        returnPromises: true,
      });

      Object.values(sources).forEach(({ retrieve }) =>
        expect(retrieve.series.metadata).toHaveBeenCalledWith({
          StudyInstanceUID: 's',
          returnPromises: true,
          deferSeriesMetadata: true,
        })
      );
      expect(store.a.dataSourceName).toBe('dataSource1');
      expect(store.b.dataSourceName).toBe('dataSource1');
      expect(store.c.dataSourceName).toBe('dataSource3');
      // Only requests: the route starts each, and the instances of a series come from
      // its data source only.
      expect(requests).toEqual([a1, b1]);
      [a1, b1, b2].forEach(({ start }) => expect(start).not.toHaveBeenCalled());
    });

    it('asks for requests and starts each kept one once for a caller that wants the instances now', async () => {
      const [a1, a2, b2] = [request('a'), request('a'), request('b')];
      let deliverA: () => void;
      a1.start.mockImplementation(
        () => new Promise<string>(resolve => (deliverA = () => resolve('a')))
      );
      const { api, sources } = mergeOf({
        dataSource1: async () => [a1],
        dataSource2: async () => [a2, b2],
        // A source with nothing for the study.
        dataSource3: async () => undefined,
      });
      let answered = false;

      const answer = api.retrieve.series
        .metadata({ StudyInstanceUID: 's', madeInClient: true })
        .then(value => {
          answered = true;
          return value;
        });
      await new Promise(resolve => setTimeout(resolve, 0));

      Object.values(sources).forEach(({ retrieve }) =>
        expect(retrieve.series.metadata).toHaveBeenCalledWith({
          StudyInstanceUID: 's',
          madeInClient: true,
          returnPromises: true,
          deferSeriesMetadata: true,
        })
      );
      expect(a1.start).toHaveBeenCalledTimes(1);
      expect(b2.start).toHaveBeenCalledTimes(1);
      expect(a2.start).not.toHaveBeenCalled();
      // It answers when the series are delivered.
      expect(answered).toBe(false);
      deliverA();
      await expect(answer).resolves.toEqual([a1.metadata, b2.metadata]);
      expect(store.a.dataSourceName).toBe('dataSource1');
      expect(store.b.dataSourceName).toBe('dataSource2');
    });

    it('keeps the request of the data source that a series has already', async () => {
      store.a.dataSourceName = 'dataSource2';
      const [a1, a2] = [request('a'), request('a')];
      const { api } = mergeOf({ dataSource1: async () => [a1], dataSource2: async () => [a2] });

      await expect(
        api.retrieve.series.metadata({ StudyInstanceUID: 's', returnPromises: true })
      ).resolves.toEqual([a2]);
      expect(store.a.dataSourceName).toBe('dataSource2');
    });

    it('does not replace the owner when only a different source responds', async () => {
      store.a.dataSourceName = 'offline';
      const a1 = request('a');
      const { api } = mergeOf({ dataSource1: async () => [a1] });
      await expect(api.retrieve.series.metadata({ StudyInstanceUID: 's' })).resolves.toEqual([]);
      expect(a1.start).not.toHaveBeenCalled();
      expect(store.a.dataSourceName).toBe('offline');
    });

    it('does not publish after leaving a mode while one member is still loading', async () => {
      const a1 = request('a');
      const { api } = mergeOf({ dataSource1: async () => [a1] });
      const pending = api.retrieve.series.metadata({ StudyInstanceUID: 's' });
      endDataSourceSession();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(store.a.dataSourceName).toBeUndefined();
      expect(a1.start).not.toHaveBeenCalled();
    });

    it('delivers other series even if a request throws before returning a promise', async () => {
      const [a1, b1] = [request('a'), request('b')];
      a1.start.mockImplementation(() => {
        throw new Error('unavailable');
      });
      const { api } = mergeOf({ dataSource1: async () => [a1, b1] });
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        await expect(api.retrieve.series.metadata({ StudyInstanceUID: 's' })).resolves.toEqual([
          a1.metadata,
          b1.metadata,
        ]);
        expect(b1.start).toHaveBeenCalledTimes(1);
      } finally {
        warn.mockRestore();
      }
    });

    it('goes on without a data source that fails, or a series that cannot be delivered', async () => {
      const [a2, b2] = [request('a'), request('b')];
      const failure = new Error('series a is gone');
      a2.start.mockRejectedValue(failure);
      const { api } = mergeOf({
        dataSource1: async () => {
          throw new Error('down');
        },
        dataSource2: async () => [a2, b2],
      });
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

      await expect(api.retrieve.series.metadata({ StudyInstanceUID: 's' })).resolves.toEqual([
        a2.metadata,
        b2.metadata,
      ]);

      expect(b2.start).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        "[MergeDataSource] retrieve.series.metadata from 'dataSource1' failed:",
        expect.objectContaining({ message: 'down' })
      );
      expect(warn).toHaveBeenCalledWith(
        '[MergeDataSource] a series could not be delivered:',
        failure
      );
      warn.mockRestore();
    });

    it('gives no request for the plain summaries of a source that does not defer its instances', async () => {
      const a1 = request('a');
      const { api } = mergeOf({
        dataSource1: async () => [a1],
        // A list of series summaries, without `start`.
        dataSource2: async () => [{ StudyInstanceUID: 's', SeriesInstanceUID: 'b' }],
        dataSource3: async () => ({ c: { StudyInstanceUID: 's', SeriesInstanceUID: 'c' } }),
      });

      await expect(
        api.retrieve.series.metadata({ StudyInstanceUID: 's', returnPromises: true })
      ).resolves.toEqual([a1]);
      expect(store.b.dataSourceName).toBe('dataSource2');
      expect(store.c.dataSourceName).toBe('dataSource3');
      // A caller that wants the instances now gets their summaries too.
      await expect(api.retrieve.series.metadata({ StudyInstanceUID: 's' })).resolves.toEqual([
        a1.metadata,
        { StudyInstanceUID: 's', SeriesInstanceUID: 'b' },
        { StudyInstanceUID: 's', SeriesInstanceUID: 'c' },
      ]);
    });
  });

  describe('callForAllDataSources', () => {
    it('should call the correct functions and return the merged data', () => {
      /** Arrange */
      extensionManager.getDataSources = jest.fn(dataSourceName => [
        {
          [pathSync]: () => dataSourceAndUIDsMap[dataSourceName],
        },
      ]);

      /** Act */
      const data = callForAllDataSources({
        path: pathSync,
        args: [],
        extensionManager: extensionManager as any,
        dataSourceNames: ['dataSource2', 'dataSource3'],
        defaultDataSourceName: 'dataSource1',
      });

      /** Assert */
      expect(extensionManager.getDataSources).toHaveBeenCalledTimes(2);
      expect(extensionManager.getDataSources).toHaveBeenCalledWith('dataSource2');
      expect(extensionManager.getDataSources).toHaveBeenCalledWith('dataSource3');
      expect(data).toEqual(['234', '345']);
    });
  });

  describe('callForDefaultDataSource', () => {
    it('should call the correct function and return the data', () => {
      /** Arrange */
      extensionManager.getDataSources = jest.fn(dataSourceName => [
        {
          [pathSync]: () => dataSourceAndUIDsMap[dataSourceName],
        },
      ]);

      /** Act */
      const data = callForDefaultDataSource({
        path: pathSync,
        args: [],
        extensionManager: extensionManager as any,
        defaultDataSourceName: 'dataSource2',
      });

      /** Assert */
      expect(extensionManager.getDataSources).toHaveBeenCalledTimes(1);
      expect(extensionManager.getDataSources).toHaveBeenCalledWith('dataSource2');
      expect(data).toEqual(['234']);
    });
  });

  describe('callForSeries', () => {
    it('should call the correct function and return the data', () => {
      const mockedGetSeries = DicomMetadataStore.getSeries as jest.Mock;

      /** Arrange */
      mockedGetSeries.mockImplementationOnce(() => [series2]);
      extensionManager.getDataSources = jest.fn(dataSourceName => [
        {
          [pathSync]: () => dataSourceAndUIDsMap[dataSourceName],
        },
      ]);

      /** Act */
      const data = callForSeries({
        path: pathSync,
        args: [dataSourceAndDSMap['dataSource2']],
        extensionManager: extensionManager as any,
        defaultDataSourceName: 'dataSource2',
      });

      /** Assert */
      expect(extensionManager.getDataSources).toHaveBeenCalledTimes(1);
      expect(extensionManager.getDataSources).toHaveBeenCalledWith('dataSource2');
      expect(data).toEqual(['234']);
    });
  });

  describe('createMergeDataSourceApi', () => {
    afterEach(() => {
      (IWebApiDataSource.create as jest.Mock).mockReset();
      (DicomMetadataStore.getSeries as jest.Mock).mockReset();
    });

    /** The merge of `sources`; the first one is its default data source. */
    const mergeOf = (sources: Record<string, object>) => {
      (IWebApiDataSource.create as jest.Mock).mockImplementation(impl => impl);
      const dataSourceNames = Object.keys(sources);
      return createMergeDataSourceApi(
        { seriesMerge: { dataSourceNames, defaultDataSourceName: dataSourceNames[0] } },
        undefined,
        {
          dataSourceDefs: Object.fromEntries(
            dataSourceNames.map(name => [name, { configuration: {} }])
          ),
          getDataSources: (name: string) => [sources[name]],
        }
      );
    };

    it('waits for every data source to initialize; one that fails does not stop the others', async () => {
      let finish: () => void;
      const sources = {
        dataSource1: { initialize: jest.fn() },
        // As the DICOM JSON data source, which fetches its manifest.
        dataSource2: {
          initialize: jest.fn(() => new Promise<void>(resolve => (finish = resolve))),
        },
        dataSource3: {
          initialize: jest.fn(async () => {
            throw new Error('Missing required "url" query parameter');
          }),
        },
      };
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const options = { params: {}, query: new URLSearchParams() };
      let initialized = false;

      const initializing = mergeOf(sources)
        .initialize(options)
        .then(() => (initialized = true));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(initialized).toBe(false);
      finish();
      await initializing;

      Object.values(sources).forEach(({ initialize }) =>
        expect(initialize).toHaveBeenCalledWith(options)
      );
      expect(warn).toHaveBeenCalledWith(
        "[MergeDataSource] initialize from 'dataSource3' failed:",
        expect.objectContaining({ message: 'Missing required "url" query parameter' })
      );
      warn.mockRestore();
    });

    it('names each study of its data sources once', () => {
      const options = { params: {}, query: new URLSearchParams('StudyInstanceUIDs=1,2') };
      const api = mergeOf({
        dataSource1: { getStudyInstanceUIDs: () => ['1', '2'] },
        // The local data source names the studies of the URL that it has.
        dataSource2: { getStudyInstanceUIDs: () => ['2'] },
        // A DICOM JSON data source without a manifest names none.
        dataSource3: { getStudyInstanceUIDs: () => undefined },
      });

      expect(api.getStudyInstanceUIDs(options)).toEqual(['1', '2']);
      // When none names a study, the answer stays as the data sources gave it.
      expect(
        mergeOf({ dataSource1: { getStudyInstanceUIDs: () => [undefined] } }).getStudyInstanceUIDs(
          options
        )
      ).toEqual([undefined]);
    });

    it('sends instance calls to the data source that holds the series', () => {
      (IWebApiDataSource.create as jest.Mock).mockImplementation(impl => impl);
      (DicomMetadataStore.getSeries as jest.Mock).mockImplementation((_study, series) =>
        series === '234' ? { dataSourceName: 'dataSource2', RetrieveAETitle: 'ARCHIVE' } : undefined
      );
      const sources = {
        dataSource1: { getImageIdsForInstance: jest.fn(), retrieve: {} },
        dataSource2: {
          getImageIdsForInstance: jest.fn(() => 'wadors:frame'),
          retrieve: {
            prefetchInstanceFrames: jest.fn(() => 'prefetch'),
            bulkDataURI: jest.fn(() => 'bulk'),
          },
        },
      };
      const api = createMergeDataSourceApi(
        {
          seriesMerge: {
            dataSourceNames: Object.keys(sources),
            defaultDataSourceName: 'dataSource1',
          },
        } as never,
        {} as never,
        { getDataSources: (name: string) => [sources[name]] }
      );
      // The DICOM RetrieveAETitle of the archive does not select the data source.
      const instance = { StudyInstanceUID: '1', SeriesInstanceUID: '234', RetrieveAETitle: 'X' };

      expect(api.getImageIdsForInstance({ instance })).toBe('wadors:frame');
      expect(api.retrieve.prefetchInstanceFrames({ instance, imageId: 'x' })).toBe('prefetch');
      expect(api.retrieve.bulkDataURI({ ...instance, BulkDataURI: 'b' })).toBe('bulk');
      expect(sources.dataSource1.getImageIdsForInstance).not.toHaveBeenCalled();
      // The default data source has no prefetchInstanceFrames, so the caller falls back.
      expect(
        api.retrieve.prefetchInstanceFrames({ instance: { SeriesInstanceUID: 'other' } })
      ).toBeUndefined();
      // A default data source without a DICOMweb client (JSON, local) gives no client.
      expect(api.retrieve.getWadoDicomWebClient()).toBeUndefined();
    });

    describe('the thumbnail getter, URLs and DICOMweb client of an instance', () => {
      const instance = { StudyInstanceUID: '1', SeriesInstanceUID: '234' };

      /**
       * A merge whose default data source is `dataSource1`. The merge recorded `owner` as
       * the data source of the series '234', and no data source for the other series.
       */
      const createApi = (sources: Record<string, object>, owner?: string) => {
        (IWebApiDataSource.create as jest.Mock).mockImplementation(impl => impl);
        (DicomMetadataStore.getSeries as jest.Mock).mockImplementation((_study, series) =>
          series === '234' ? { dataSourceName: owner } : undefined
        );
        return createMergeDataSourceApi(
          {
            seriesMerge: {
              dataSourceNames: Object.keys(sources),
              defaultDataSourceName: 'dataSource1',
            },
          } as never,
          {} as never,
          { getDataSources: (name: string) => (sources[name] ? [sources[name]] : undefined) }
        );
      };

      /** A data source whose retrieve methods must not be called. */
      const otherSource = () => ({
        retrieve: {
          getGetThumbnailSrc: jest.fn(),
          directURL: jest.fn(),
          renderedURL: jest.fn(),
          getWadoDicomWebClient: jest.fn(),
          part10: jest.fn(),
        },
      });

      it('come from the data source of the series, called on its retrieve object', async () => {
        const client = {};
        const answer = { url: 'blob:owned', revoke: jest.fn() };
        const owner = {
          retrieve: {
            directURL: jest.fn(
              ({ defaultPath = '/rendered' }: { defaultPath?: string }) =>
                `https://second${defaultPath}`
            ),
            renderedURL: jest.fn(async () => answer),
            // As the DICOMweb data source does, it reads its retrieve methods from `this`.
            getGetThumbnailSrc() {
              return () => this.directURL({ defaultPath: '/thumbnail' });
            },
            getWadoDicomWebClient: jest.fn(() => client),
          },
        };
        const defaultSource = otherSource();
        const api = createApi({ dataSource1: defaultSource, dataSource2: owner }, 'dataSource2');
        const params = { instance, tag: 'PixelData', singlepart: 'video' };
        const options = { signal: new AbortController().signal };

        expect(api.retrieve.getGetThumbnailSrc(instance, 'imageId')()).toBe(
          'https://second/thumbnail'
        );
        expect(api.retrieve.directURL(params)).toBe('https://second/rendered');
        // The answer keeps the revoke of the object URL that the source made.
        await expect(api.retrieve.renderedURL(params, options)).resolves.toBe(answer);
        expect(owner.retrieve.renderedURL).toHaveBeenCalledWith(params, options);
        expect(api.retrieve.getWadoDicomWebClient(instance)).toBe(client);
        Object.values(defaultSource.retrieve).forEach(method =>
          expect(method).not.toHaveBeenCalled()
        );
      });

      it('are absent when the data source of the series lacks them; no other source is asked', async () => {
        const defaultSource = otherSource();
        const api = createApi(
          { dataSource1: defaultSource, dataSource2: { retrieve: {} } },
          'dataSource2'
        );

        expect(api.retrieve.getGetThumbnailSrc(instance)).toBeUndefined();
        expect(api.retrieve.directURL({ instance })).toBeUndefined();
        await expect(api.retrieve.renderedURL({ instance }, {})).resolves.toStrictEqual({
          url: null,
        });
        expect(api.retrieve.getWadoDicomWebClient(instance)).toBeUndefined();
        // A Part 10 retrieval that the data source cannot make is a rejection.
        await expect(api.retrieve.part10({ instance })).rejects.toThrow(
          'does not retrieve Part 10 objects'
        );
        Object.values(defaultSource.retrieve).forEach(method =>
          expect(method).not.toHaveBeenCalled()
        );
      });

      it('give the Part 10 request to the data source of the series, as it is', async () => {
        const bytes = new ArrayBuffer(8);
        const owner = { retrieve: { part10: jest.fn(async () => bytes) } };
        const defaultSource = otherSource();
        const api = createApi({ dataSource1: defaultSource, dataSource2: owner }, 'dataSource2');
        const request = { instance, signal: new AbortController().signal };

        await expect(api.retrieve.part10(request)).resolves.toBe(bytes);

        expect(owner.retrieve.part10).toHaveBeenCalledWith(request);
        expect(owner.retrieve.part10.mock.contexts[0]).toBe(owner.retrieve);
        expect(defaultSource.retrieve.part10).not.toHaveBeenCalled();
      });

      it('give the rejection of the data source of the series, and of a series of no known source from the default', async () => {
        const failure = new Error('404');
        const owner = { retrieve: { part10: jest.fn(async () => Promise.reject(failure)) } };
        const bytes = new ArrayBuffer(4);
        const defaultSource = { retrieve: { part10: jest.fn(async () => bytes) } };
        const api = createApi({ dataSource1: defaultSource, dataSource2: owner }, 'dataSource2');

        await expect(api.retrieve.part10({ instance })).rejects.toBe(failure);
        expect(defaultSource.retrieve.part10).not.toHaveBeenCalled();
        const unknown = { StudyInstanceUID: '1', SeriesInstanceUID: 'unknown' };
        await expect(api.retrieve.part10({ instance: unknown })).resolves.toBe(bytes);
      });

      it('come from the default data source for a series of no known data source, and for no instance', async () => {
        const client = {};
        const answer = { url: 'blob:default', revoke: jest.fn() };
        const bytes = new ArrayBuffer(2);
        // As a local or DICOM JSON default data source, it has no thumbnail getter.
        const defaultSource = {
          retrieve: {
            renderedURL: jest.fn(async () => answer),
            getWadoDicomWebClient: jest.fn(() => client),
            part10: jest.fn(async () => bytes),
          },
          getImageIdsForInstance: jest.fn(() => 'default:frame'),
        };
        const api = createApi({ dataSource1: defaultSource }, 'dataSource1');
        const unknown = { StudyInstanceUID: '1', SeriesInstanceUID: 'unknown' };

        expect(api.retrieve.getGetThumbnailSrc(unknown, 'imageId')).toBeUndefined();
        await expect(api.retrieve.renderedURL({ instance: unknown }, {})).resolves.toBe(answer);
        await expect(api.retrieve.part10({ instance: unknown })).resolves.toBe(bytes);
        expect(api.getImageIdsForInstance({ instance: unknown })).toBe('default:frame');
        expect(api.retrieve.getWadoDicomWebClient(unknown)).toBe(client);
        // With no instance, the client is the one of the default data source.
        expect(api.retrieve.getWadoDicomWebClient()).toBe(client);
      });

      it('never come from the default data source for a series of a data source that was removed', async () => {
        // The default can be another server than the one that has the series.
        const defaultSource = {
          ...otherSource(),
          getImageIdsForInstance: jest.fn(),
          getImageIdsForDisplaySet: jest.fn(),
        };
        // The merge recorded a name that is not a data source any more for the series '234'.
        const api = createApi({ dataSource1: defaultSource }, 'removed');
        const displaySet = { ...instance, images: [instance] };

        expect(api.retrieve.getGetThumbnailSrc(instance, 'imageId')).toBeUndefined();
        expect(api.retrieve.directURL({ instance })).toBeUndefined();
        await expect(api.retrieve.renderedURL({ instance }, {})).resolves.toStrictEqual({
          url: null,
        });
        await expect(api.retrieve.part10({ instance })).rejects.toThrow('Part 10');
        expect(api.retrieve.getWadoDicomWebClient(instance)).toBeUndefined();
        expect(api.getImageIdsForInstance({ instance })).toBeUndefined();
        expect(api.getImageIdsForDisplaySet(displaySet)).toBeUndefined();
        [
          ...Object.values(defaultSource.retrieve),
          defaultSource.getImageIdsForInstance,
          defaultSource.getImageIdsForDisplaySet,
        ].forEach(method => expect(method).not.toHaveBeenCalled());
      });

      it('give the directURL of a source without renderedURL as a URL that the source keeps', async () => {
        const custom = { retrieve: { directURL: jest.fn(async () => 'blob:kept-by-the-source') } };
        const api = createApi({ dataSource1: otherSource(), dataSource2: custom }, 'dataSource2');
        const params = { instance, tag: 'PixelData' };
        const options = { signal: new AbortController().signal };
        const gaveUp = new AbortController();
        gaveUp.abort();

        // No revoke: the caller does not own the URL.
        await expect(api.retrieve.renderedURL(params, options)).resolves.toStrictEqual({
          url: 'blob:kept-by-the-source',
        });
        expect(custom.retrieve.directURL).toHaveBeenCalledWith(params);
        // A caller that gave up starts nothing.
        await expect(
          api.retrieve.renderedURL(params, { signal: gaveUp.signal })
        ).resolves.toStrictEqual({ url: null });
        expect(custom.retrieve.directURL).toHaveBeenCalledTimes(1);
      });
    });
  });
});
