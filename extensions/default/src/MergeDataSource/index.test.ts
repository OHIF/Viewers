import { DicomMetadataStore, IWebApiDataSource } from '@ohif/core';
import {
  mergeMap,
  callForAllDataSourcesAsync,
  callForAllDataSources,
  callForDefaultDataSource,
  callByRetrieveAETitle,
  createMergeDataSourceApi,
} from './index';

jest.mock('@ohif/core');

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

    it('gives a series to the first configured source that has it', async () => {
      const metadataPath = 'retrieve.series.metadata';
      const store = {
        a: { SeriesInstanceUID: 'a' } as Record<string, string>,
        b: { SeriesInstanceUID: 'b' } as Record<string, string>,
        c: { SeriesInstanceUID: 'c' } as Record<string, string>,
      };
      (DicomMetadataStore.getSeries as jest.Mock).mockImplementation(
        (_study, series) => store[series]
      );
      const entry = (SeriesInstanceUID, source) => ({
        metadata: { StudyInstanceUID: 's', SeriesInstanceUID },
        source,
      });
      const results = {
        // The default source answers last, but it is first in the configured order.
        dataSource1: () =>
          new Promise(resolve => setTimeout(() => resolve([entry('a', 1), entry('b', 1)]), 5)),
        dataSource2: async () => [entry('b', 2)],
        // A source without lazy load gives an object keyed by SeriesInstanceUID.
        dataSource3: async () => ({
          c: { StudyInstanceUID: 's', SeriesInstanceUID: 'c' },
        }),
      };
      extensionManager.getDataSources = jest.fn(name => [{ [metadataPath]: results[name] }]);

      const data = await callForAllDataSourcesAsync({
        mergeMap,
        path: metadataPath,
        args: [],
        extensionManager: extensionManager as any,
        dataSourceNames: ['dataSource3', 'dataSource2', 'dataSource1'],
        defaultDataSourceName: 'dataSource1',
      });

      expect(store.a.dataSourceName).toBe('dataSource1');
      expect(store.b.dataSourceName).toBe('dataSource1');
      expect(store.c.dataSourceName).toBe('dataSource3');
      // Only the first source loads a series that two sources have.
      expect(
        data.map(({ metadata, source }) => metadata && `${metadata.SeriesInstanceUID}${source}`)
      ).toEqual(['a1', 'b1', undefined]);
      (DicomMetadataStore.getSeries as jest.Mock).mockReset();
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

  describe('callByRetrieveAETitle', () => {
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
      const data = callByRetrieveAETitle({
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

    it('uses the default data source when the dataSourceName is not a data source', () => {
      /** Arrange */
      (DicomMetadataStore.getSeries as jest.Mock).mockImplementationOnce(() => ({
        dataSourceName: 'ARCHIVE',
      }));
      const sources = { dataSource1: { [pathSync]: () => 'from the default data source' } };
      extensionManager.getDataSources = jest.fn(dataSourceName =>
        sources[dataSourceName] ? [sources[dataSourceName]] : undefined
      );

      /** Act */
      const data = callByRetrieveAETitle({
        path: pathSync,
        args: [{ StudyInstanceUID: '1', SeriesInstanceUID: '234' }],
        extensionManager: extensionManager as any,
        defaultDataSourceName: 'dataSource1',
      });

      /** Assert */
      expect(extensionManager.getDataSources).toHaveBeenCalledWith('ARCHIVE');
      expect(data).toBe('from the default data source');
    });
  });

  describe('createMergeDataSourceApi', () => {
    afterEach(() => {
      (IWebApiDataSource.create as jest.Mock).mockReset();
      (DicomMetadataStore.getSeries as jest.Mock).mockReset();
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
  });
});
