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

// Only the pieces the lazy series metadata path uses.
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

const servicesManager = {
  services: {
    userAuthenticationService: { getAuthorizationHeader: () => ({}) },
  },
};

const StudyInstanceUID = '1.2.3';
const SeriesInstanceUID = '1.2.3.4';

describe('DicomWebDataSource series configuration', () => {
  it('sets the RetrieveAETitle of the series response on each instance of the series', async () => {
    (retrieveStudyMetadata as jest.Mock).mockResolvedValue({
      preLoadData: [{ StudyInstanceUID, SeriesInstanceUID, RetrieveAETitle: 'PUBLICAE' }],
      promises: [
        {
          start: jest.fn().mockResolvedValue([
            {
              '0020000D': { vr: 'UI', Value: [StudyInstanceUID] },
              '0020000E': { vr: 'UI', Value: [SeriesInstanceUID] },
              '00080018': { vr: 'UI', Value: ['1.2.3.4.5'] },
              // The archive gives itself a different AE title in the instance metadata.
              '00080054': { vr: 'AE', Value: ['ARCHIVE'] },
            },
          ]),
        },
      ],
    });
    const dataSource = createDicomWebApi(
      { name: 'dicomweb', wadoRoot: 'https://server.example/dicomweb', enableStudyLazyLoad: true },
      servicesManager
    );
    dataSource.initialize({ params: {}, query: new URLSearchParams() });

    await dataSource.retrieve.series.metadata({ StudyInstanceUID });

    const [instance] = (DicomMetadataStore.addInstances as jest.Mock).mock.calls[0][0];
    expect(instance.retrieveAETitle).toBe('PUBLICAE');
    // RetrieveAETitle is multi-valued (VM 1-n), so the metadata keeps it as a list.
    expect(instance.RetrieveAETitle).toEqual(['ARCHIVE']);
    // Not enumerable, so the value is not written when the instance is saved.
    expect(Object.keys(instance)).not.toContain('retrieveAETitle');
  });
});
