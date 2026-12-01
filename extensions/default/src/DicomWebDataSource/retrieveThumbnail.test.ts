import { getGetThumbnailSrc } from './retrieveThumbnail';

// The thumbnail code reads only the series configuration from @ohif/core.
jest.mock('@ohif/core', () => ({
  utils: {
    getSeriesConfiguration: jest.requireActual('@ohif/core/src/utils/getSeriesConfiguration')
      .default,
  },
}));

const wadoRoot = 'https://server.example/dicomweb';
const seriesPath = '/studies/1.2.3/series/1.2.3.4';
const instancePath = `${seriesPath}/instances/1.2.3.4.5`;

function createDeps({ thumbnailContext, config }) {
  const bulkDataURI = jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3]).buffer);
  const searchForInstances = jest.fn();
  const getThumbnailSrc = getGetThumbnailSrc({
    thumbnailContext,
    imageId: undefined,
    config: { wadoRoot, ...config },
    getAuthorizationHeader: () => ({}),
    qidoDicomWebClient: { headers: {}, searchForInstances },
    retrieve: { directURL: jest.fn(), bulkDataURI },
  });
  return { getThumbnailSrc, bulkDataURI, searchForInstances };
}

function instanceContext(NumberOfFrames?: number | string) {
  return {
    StudyInstanceUID: '1.2.3',
    SeriesInstanceUID: '1.2.3.4',
    SOPInstanceUID: '1.2.3.4.5',
    NumberOfFrames,
  };
}

describe('getGetThumbnailSrc', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    URL.createObjectURL = jest.fn().mockReturnValue('blob:thumbnail');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  describe('with the bulkDataRetrieve strategy', () => {
    it.each([
      ['rendered', 71, `${instancePath}/frames/1/rendered`],
      ['rendered', '227', `${instancePath}/frames/1/rendered`],
      ['rendered', 1, `${instancePath}/rendered`],
      ['rendered', undefined, `${instancePath}/rendered`],
      ['thumbnail', 71, `${instancePath}/thumbnail`],
    ])(
      'requests %s for an instance with %j frames from %s',
      async (thumbnailRendering, numberOfFrames, path) => {
        const { getThumbnailSrc, bulkDataURI } = createDeps({
          thumbnailContext: instanceContext(numberOfFrames),
          config: { thumbnailRendering },
        });

        await expect(getThumbnailSrc()).resolves.toBe('blob:thumbnail');
        expect(bulkDataURI).toHaveBeenCalledWith(
          expect.objectContaining({ BulkDataURI: `${wadoRoot}${path}?accept=image%2Fjpeg` })
        );
      }
    );
  });

  describe('with the fetch strategy', () => {
    it('requests the first frame rendered for an instance with more than one frame', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, blob: async () => new Blob() });
      const { getThumbnailSrc } = createDeps({
        thumbnailContext: instanceContext(71),
        config: { thumbnailRendering: 'rendered', thumbnailRequestStrategy: 'fetch' },
      });

      await expect(getThumbnailSrc()).resolves.toBe('blob:thumbnail');
      expect(global.fetch).toHaveBeenCalledWith(
        `${wadoRoot}${instancePath}/frames/1/rendered?viewport=256%2C256`,
        expect.anything()
      );
    });

    it('requests the first frame rendered when the series fallback finds an instance with more than one frame', async () => {
      // The series-level request fails first, which logs a warning.
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 400 })
        .mockResolvedValueOnce({ ok: true, blob: async () => new Blob() });
      const { getThumbnailSrc, searchForInstances } = createDeps({
        thumbnailContext: { StudyInstanceUID: '1.2.3', SeriesInstanceUID: '1.2.3.4' },
        config: { thumbnailRendering: 'rendered', thumbnailRequestStrategy: 'fetch' },
      });
      searchForInstances.mockResolvedValue([
        { '00080018': { Value: ['1.2.3.4.5'] }, '00280008': { vr: 'IS', Value: [71] } },
      ]);

      await expect(getThumbnailSrc()).resolves.toBe('blob:thumbnail');
      expect(searchForInstances).toHaveBeenCalledWith(
        expect.objectContaining({
          queryParams: { limit: 1, includefield: '00080018,00280008' },
        })
      );
      expect(global.fetch).toHaveBeenLastCalledWith(
        `${wadoRoot}${instancePath}/frames/1/rendered?viewport=256%2C256`,
        expect.anything()
      );
    });
  });

  describe('with configurationByAe', () => {
    const config = {
      thumbnailRendering: 'thumbnail',
      configurationByAe: {
        PUBLICAE: { thumbnailRendering: 'rendered', wadoRoot: 'https://other.example/dicomweb' },
      },
    };

    // The data source sets the AE title on each instance as a property that is not enumerable.
    function instanceOnAe(retrieveAETitle: string) {
      const instance = instanceContext(1);
      Object.defineProperty(instance, 'retrieveAETitle', {
        value: retrieveAETitle,
        enumerable: false,
      });
      return instance;
    }

    it.each([
      ['publicae', 'rendered'],
      ['OTHERAE', 'thumbnail'],
    ])(
      'for a series on AE %s, requests %s from the WADO root of the data source',
      async (retrieveAETitle, endpoint) => {
        const { getThumbnailSrc, bulkDataURI } = createDeps({
          thumbnailContext: instanceOnAe(retrieveAETitle),
          config,
        });

        await expect(getThumbnailSrc()).resolves.toBe('blob:thumbnail');
        expect(bulkDataURI).toHaveBeenCalledWith(
          expect.objectContaining({
            BulkDataURI: `${wadoRoot}${instancePath}/${endpoint}?accept=image%2Fjpeg`,
          })
        );
      }
    );
  });
});
