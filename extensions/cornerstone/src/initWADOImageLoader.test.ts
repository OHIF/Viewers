import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import { classes, DicomMetadataStore } from '@ohif/core';
import initWADOImageLoader from './initWADOImageLoader';

jest.mock('@cornerstonejs/core', () => ({
  volumeLoader: { registerVolumeLoader: jest.fn() },
}));

jest.mock('@cornerstonejs/core/loaders', () => ({
  cornerstoneStreamingImageVolumeLoader: jest.fn(),
  cornerstoneStreamingDynamicImageVolumeLoader: jest.fn(),
}));

jest.mock('@cornerstonejs/dicom-image-loader', () => ({
  __esModule: true,
  default: { init: jest.fn() },
}));

jest.mock('@ohif/core', () => ({
  classes: {
    MetadataProvider: {
      // The same parse of a WADO-RS image ID as the metadata provider.
      getUIDsFromImageID: jest.fn((imageId: string) => {
        if (!imageId.startsWith('wadors:')) {
          return undefined;
        }
        const [StudyInstanceUID, , SeriesInstanceUID, , SOPInstanceUID] = imageId
          .split('/studies/')[1]
          .split('/');
        return { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID };
      }),
    },
  },
  DicomMetadataStore: { getInstance: jest.fn() },
  errorHandler: { getHTTPErrorHandler: jest.fn() },
  utils: {
    generateAcceptHeader: jest.fn(() => 'multipart/related; type=application/octet-stream'),
  },
}));

const ACCEPT = 'multipart/related; type=application/octet-stream';
const FRAME_URL =
  'https://archive.example.com/dicomweb/studies/1.2/series/1.2.3/instances/1.2.3.4/frames/1';
const IMAGE_ID = `wadors:${FRAME_URL}`;
const UIDS = { StudyInstanceUID: '1.2', SeriesInstanceUID: '1.2.3', SOPInstanceUID: '1.2.3.4' };

type BeforeSend = (xhr: unknown, imageIdOrUrl?: string) => Record<string, string>;

const getInstance = DicomMetadataStore.getInstance as jest.Mock;
const getUIDsFromImageID = classes.MetadataProvider.getUIDsFromImageID as jest.Mock;

/** Initializes the image loader and gets the `beforeSend` that it gives to the loader. */
function initBeforeSend(sourceConfig = {}) {
  const userAuthenticationService = {
    getAuthorizationHeader: jest.fn(() => ({ Authorization: 'Bearer token' })),
  };
  const extensionManager = {
    getActiveDataSource: () => [{ getConfig: () => sourceConfig }],
  };
  (dicomImageLoader.init as jest.Mock).mockClear();
  initWADOImageLoader(userAuthenticationService, { maxNumberOfWebWorkers: 1 }, extensionManager);
  const [[{ beforeSend }]] = (dicomImageLoader.init as jest.Mock).mock.calls;
  return { beforeSend: beforeSend as BeforeSend, userAuthenticationService };
}

/** Puts an instance in the metadata store, with the header function of its data source. */
function storeInstance(getAuthorizationHeader?: jest.Mock) {
  const instance = { ...UIDS, ...(getAuthorizationHeader && { getAuthorizationHeader }) };
  getInstance.mockImplementation((studyUID, seriesUID, sopUID) =>
    studyUID === UIDS.StudyInstanceUID &&
    seriesUID === UIDS.SeriesInstanceUID &&
    sopUID === UIDS.SOPInstanceUID
      ? instance
      : undefined
  );
}

describe('initWADOImageLoader beforeSend', () => {
  beforeEach(() => {
    getInstance.mockReset();
    getUIDsFromImageID.mockClear();
  });

  it('asks the data source of the instance for the authorization header', () => {
    const getAuthorizationHeader = jest.fn(() => ({ Authorization: 'Bearer instance' }));
    storeInstance(getAuthorizationHeader);
    const { beforeSend, userAuthenticationService } = initBeforeSend();

    expect(beforeSend({}, IMAGE_ID)).toEqual({ Accept: ACCEPT, Authorization: 'Bearer instance' });
    expect(getAuthorizationHeader).toHaveBeenCalledWith({ url: IMAGE_ID, kind: 'frame', ...UIDS });
    expect(userAuthenticationService.getAuthorizationHeader).not.toHaveBeenCalled();
  });

  it('sends no authorization header when the data source of the instance does not allow it', () => {
    storeInstance(jest.fn(() => ({})));
    const { beforeSend } = initBeforeSend();

    expect(beforeSend({}, IMAGE_ID)).toEqual({ Accept: ACCEPT });
  });

  it('finds the instance of a streamed request by its URL', () => {
    const getAuthorizationHeader = jest.fn(() => ({ Authorization: 'Bearer instance' }));
    storeInstance(getAuthorizationHeader);
    const { beforeSend } = initBeforeSend();
    const relativeFrameURL = FRAME_URL.replace('https://archive.example.com', '');

    expect(beforeSend(null, FRAME_URL)).toEqual({
      Accept: ACCEPT,
      Authorization: 'Bearer instance',
    });
    expect(beforeSend(null, relativeFrameURL)).toEqual({
      Accept: ACCEPT,
      Authorization: 'Bearer instance',
    });
    expect(getUIDsFromImageID).toHaveBeenCalledWith(IMAGE_ID);
    expect(getUIDsFromImageID).toHaveBeenCalledWith(`wadors:${relativeFrameURL}`);
    expect(getAuthorizationHeader).toHaveBeenCalledWith({ url: FRAME_URL, kind: 'frame', ...UIDS });
  });

  it('uses the settings of the active data source for an instance without a header function', () => {
    storeInstance();
    const sourceConfig = { wadoRoot: 'https://archive.example.com/dicomweb' };
    const { beforeSend, userAuthenticationService } = initBeforeSend(sourceConfig);

    expect(beforeSend({}, IMAGE_ID)).toEqual({ Accept: ACCEPT, Authorization: 'Bearer token' });
    expect(userAuthenticationService.getAuthorizationHeader).toHaveBeenCalledWith({
      url: IMAGE_ID,
      kind: 'frame',
      dataSourceConfig: sourceConfig,
    });
  });

  it('uses the settings of the active data source for an image that has no instance', () => {
    getUIDsFromImageID.mockImplementationOnce(() => {
      throw new TypeError('not a WADO-RS image ID');
    });
    const sourceConfig = { wadoRoot: 'https://archive.example.com/dicomweb' };
    const { beforeSend, userAuthenticationService } = initBeforeSend(sourceConfig);

    beforeSend({}, 'wadouri:https://other.example.com/file.dcm');
    beforeSend({});

    expect(userAuthenticationService.getAuthorizationHeader.mock.calls).toEqual([
      [
        {
          url: 'wadouri:https://other.example.com/file.dcm',
          kind: 'frame',
          dataSourceConfig: sourceConfig,
        },
      ],
      [{ url: undefined, kind: 'frame', dataSourceConfig: sourceConfig }],
    ]);
  });
});
