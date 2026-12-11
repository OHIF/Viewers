import dicomLoaderService from './dicomLoaderService';

jest.mock('@cornerstonejs/core', () => ({ imageLoader: {} }));
jest.mock('@cornerstonejs/dicom-image-loader', () => ({}));
jest.mock('dicomweb-client', () => ({ api: { DICOMwebClient: jest.fn() } }));
jest.mock('@ohif/core', () => ({ errorHandler: { getHTTPErrorHandler: () => undefined } }));

describe('dicomLoaderService.findDicomDataPromise', () => {
  beforeEach(() => {
    global.fetch = jest.fn(() => Promise.resolve({ arrayBuffer: () => 'bytes' }));
  });

  const jsonDisplaySet = url => ({ instance: { url, SOPInstanceUID: '1.2' } });

  it('asks for the header of the URL that it fetches', async () => {
    const getAuthorizationHeader = jest.fn(() => ({ Authorization: 'Bearer t' }));

    await dicomLoaderService.findDicomDataPromise(
      jsonDisplaySet('dicomweb:https://other.example.com/rt.dcm'),
      null,
      getAuthorizationHeader
    );

    expect(getAuthorizationHeader).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://other.example.com/rt.dcm', SOPInstanceUID: '1.2' })
    );
    expect(global.fetch).toHaveBeenCalledWith('https://other.example.com/rt.dcm', {
      headers: { Authorization: 'Bearer t' },
    });
  });

  it('lets the data source of the instance decide before the caller', async () => {
    const displaySet = jsonDisplaySet('https://pacs.example.com/rt.dcm');
    displaySet.instance.getAuthorizationHeader = jest.fn(() => undefined);
    const callerGetter = jest.fn(() => ({ Authorization: 'Bearer t' }));

    await dicomLoaderService.findDicomDataPromise(displaySet, null, callerGetter);

    expect(callerGetter).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith('https://pacs.example.com/rt.dcm', {
      headers: undefined,
    });
  });

  it('sends no header when the caller gives a header object, which has no host check', async () => {
    await dicomLoaderService.findDicomDataPromise(
      jsonDisplaySet('https://other.example.com/rt.dcm'),
      null,
      { Authorization: 'Bearer t' }
    );

    expect(global.fetch).toHaveBeenCalledWith('https://other.example.com/rt.dcm', {
      headers: undefined,
    });
  });
});
