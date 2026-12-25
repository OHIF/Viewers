import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import { DicomMetadataStore } from '@ohif/core';
import initWADOImageLoader from './initWADOImageLoader';

jest.mock('@cornerstonejs/dicom-image-loader', () => ({
  __esModule: true,
  default: { init: jest.fn() },
}));

describe('image request headers', () => {
  const imageId = 'wadors:https://pacs/studies/1/series/2/instances/3/frames/1';
  const auth = { getAuthorizationHeader: jest.fn(() => ({ Authorization: 'Bearer viewer' })) };
  const active = { getConfig: () => ({ acceptHeader: ['image/jp2', 'image/jpeg'] }) };
  const owner = {
    getConfig: () => ({
      requestTransferSyntaxUID: '1.2.840.10008.1.2.4.50',
      omitQuotationForMultipartRequest: true,
    }),
  };
  const manager = {
    getActiveDataSource: jest.fn(() => [active]),
    getDataSources: jest.fn((name: string) => (name === 'original' ? [owner] : [])),
  };
  let headers: (xhr: unknown, imageId?: string) => Record<string, string>;

  beforeAll(() => {
    initWADOImageLoader(auth, {}, manager);
    headers = (dicomImageLoader.init as jest.Mock).mock.calls[0][0].beforeSend;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('uses the series owner for a WADO image requested through a merged source', () => {
    const lookup = jest.spyOn(DicomMetadataStore, 'getSeries').mockReturnValue({
      dataSourceName: 'original',
    } as ReturnType<typeof DicomMetadataStore.getSeries>);
    expect(headers({}, imageId)).toEqual({
      Accept: 'multipart/related; type=image/jpeg; transfer-syntax=1.2.840.10008.1.2.4.50',
      Authorization: 'Bearer viewer',
    });
    expect(lookup).toHaveBeenCalledWith('1', '2');
    expect(manager.getActiveDataSource).not.toHaveBeenCalled();
  });

  it('joins custom values into one Accept header when no owner has been recorded', () => {
    expect(headers({}, 'wadouri:https://pacs/instance')).toEqual({
      Accept: 'image/jp2, image/jpeg',
      Authorization: 'Bearer viewer',
    });
    expect(headers({}).Accept).toBe('image/jp2, image/jpeg');
  });

  it('never sends the active source headers after a named source disappears', () => {
    jest.spyOn(DicomMetadataStore, 'getSeries').mockReturnValue({
      dataSourceName: 'removed',
    } as ReturnType<typeof DicomMetadataStore.getSeries>);
    expect(headers({}, imageId)).toEqual({});
    expect(manager.getActiveDataSource).not.toHaveBeenCalled();
    expect(auth.getAuthorizationHeader).not.toHaveBeenCalled();
  });
});
