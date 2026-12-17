import { DicomMetadataStore } from '@ohif/core';
import { createDicomWebApi } from './index';
import { retrieveStudyMetadata } from './retrieveStudyMetadata.js';

// The data source imports the image loader for its multiframe Part 10 prefetch
// path, and that module's codec wasm entrypoints are not resolvable under jest.
jest.mock('@cornerstonejs/dicom-image-loader', () => ({
  __esModule: true,
  default: { prefetchPart10Instance: jest.fn() },
}));

jest.mock('./retrieveStudyMetadata.js', () => ({
  retrieveStudyMetadata: jest.fn(),
  deleteStudyMetadataPromise: jest.fn(),
}));

// Only the pieces the series metadata paths use.
jest.mock('@ohif/core', () => ({
  DicomMetadataStore: {
    addSeriesMetadata: jest.fn(),
    addInstances: jest.fn(),
    getStudy: jest.fn(),
  },
  IWebApiDataSource: { create: implementation => implementation },
  DICOMWeb: {},
  utils: {
    generateAcceptHeader: jest.fn(() => 'application/dicom+json'),
    resolveBulkDataTags: jest.fn(),
  },
  errorHandler: { getHTTPErrorHandler: jest.fn(() => jest.fn()) },
  classes: { MetadataProvider: { addImageIdToUIDs: jest.fn() } },
}));

const WADO_ROOT = 'https://server.example/dicomweb';
const StudyInstanceUID = '1.2.3';
const SeriesInstanceUID = '1.2.3.4';
const SOPInstanceUID = '1.2.3.4.5';

const instanceJSON = {
  '0020000D': { vr: 'UI', Value: [StudyInstanceUID] },
  '0020000E': { vr: 'UI', Value: [SeriesInstanceUID] },
  '00080018': { vr: 'UI', Value: [SOPInstanceUID] },
};

function createDataSource(settings = {}) {
  const userAuthenticationService = {
    getAuthorizationHeader: jest.fn(() => ({ Authorization: 'Bearer token' })),
  };
  const dataSource = createDicomWebApi(
    { name: 'dicomweb', wadoRoot: WADO_ROOT, qidoRoot: WADO_ROOT, ...settings },
    { services: { userAuthenticationService } }
  );
  dataSource.initialize({ params: {}, query: new URLSearchParams() });
  return { dataSource, userAuthenticationService };
}

/** Gets the first instance that the data source added to the metadata store. */
function getStoredInstance() {
  return (DicomMetadataStore.addInstances as jest.Mock).mock.calls[0][0][0];
}

describe('DicomWebDataSource authorization header', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('gives each instance of the lazy path the header of its data source and series', async () => {
    (retrieveStudyMetadata as jest.Mock).mockResolvedValue({
      preLoadData: [{ StudyInstanceUID, SeriesInstanceUID, RetrieveAETitle: 'PUBLICAE' }],
      promises: [{ start: jest.fn().mockResolvedValue([instanceJSON]) }],
    });
    const { dataSource, userAuthenticationService } = createDataSource({
      enableStudyLazyLoad: true,
    });

    await dataSource.retrieve.series.metadata({ StudyInstanceUID });
    const instance = getStoredInstance();
    const request = { url: instance.imageId, kind: 'frame', StudyInstanceUID, SeriesInstanceUID };

    expect(instance.getAuthorizationHeader(request)).toEqual({ Authorization: 'Bearer token' });
    expect(userAuthenticationService.getAuthorizationHeader).toHaveBeenLastCalledWith({
      ...request,
      // The RetrieveAETitle of the series in the series query.
      retrieveAETitle: 'PUBLICAE',
      dataSourceConfig: expect.objectContaining({ wadoRoot: WADO_ROOT }),
    });
    // Not enumerable, so the function is not written when the instance is saved.
    expect(Object.keys(instance)).not.toContain('getAuthorizationHeader');
  });

  it('gives each instance of the sync path the header of its data source', async () => {
    (retrieveStudyMetadata as jest.Mock).mockResolvedValue([instanceJSON]);
    const { dataSource, userAuthenticationService } = createDataSource();

    await dataSource.retrieve.series.metadata({ StudyInstanceUID });
    const instance = getStoredInstance();
    userAuthenticationService.getAuthorizationHeader.mockReturnValueOnce(undefined);

    expect(instance.getAuthorizationHeader({ url: instance.imageId, kind: 'frame' })).toEqual({});
    expect(userAuthenticationService.getAuthorizationHeader).toHaveBeenLastCalledWith({
      url: instance.imageId,
      kind: 'frame',
      retrieveAETitle: undefined,
      dataSourceConfig: expect.objectContaining({ wadoRoot: WADO_ROOT }),
    });
    expect(Object.keys(instance)).not.toContain('getAuthorizationHeader');
  });

  it('sends the reject request of a series with the header of that request', async () => {
    const setRequestHeader = jest
      .spyOn(XMLHttpRequest.prototype, 'setRequestHeader')
      .mockImplementation(() => undefined);
    jest.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(() => undefined);
    jest.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const { dataSource, userAuthenticationService } = createDataSource({ supportsReject: true });

    // The request gets no response here, so the promise settles only on an error.
    const onError = jest.fn();
    dataSource.reject.series(StudyInstanceUID, SeriesInstanceUID).catch(onError);
    await Promise.resolve();

    expect(onError).not.toHaveBeenCalled();

    expect(userAuthenticationService.getAuthorizationHeader).toHaveBeenCalledWith({
      url: `${WADO_ROOT}/studies/${StudyInstanceUID}/series/${SeriesInstanceUID}/reject/113001%5EDCM`,
      kind: 'reject',
      StudyInstanceUID,
      SeriesInstanceUID,
      retrieveAETitle: undefined,
      dataSourceConfig: expect.objectContaining({ wadoRoot: WADO_ROOT }),
    });
    expect(setRequestHeader).toHaveBeenCalledWith('Authorization', 'Bearer token');
    jest.restoreAllMocks();
  });
});
