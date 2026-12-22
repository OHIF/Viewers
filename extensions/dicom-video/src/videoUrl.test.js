import { metaData } from '@cornerstonejs/core';
import getSopClassHandlerModule from './getSopClassHandlerModule';
import { releaseVideoUrls } from './videoUrl';

const RENDERED_URL = 'https://pacs.example/instances/1/rendered';

let imageCount = 0;

/** The display set of a video from a data source with the given `retrieve` functions. */
function createDisplaySet(retrieve) {
  const extensionManager = { getActiveDataSource: () => [{ retrieve }] };
  const [videoHandler] = getSopClassHandlerModule({ extensionManager });
  const [displaySet] = videoHandler.getDisplaySetsFromSeries([
    {
      SOPInstanceUID: '1.2.3.1',
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.77.1.1.1',
      TransferSyntaxUID: '1.2.840.10008.1.2.4.102',
      imageId: `video:${++imageCount}`,
    },
  ]);
  return displaySet;
}

/** The URL that the Cornerstone video viewport reads. */
const getViewportUrl = ({ imageIds }) => metaData.get('imageUrlModule', imageIds[0])?.rendered;

describe('dicom-video load', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    releaseVideoUrls();
    jest.restoreAllMocks();
  });

  it('gives the viewport the URL of the video that was fetched with authorization', async () => {
    const renderedURL = jest.fn(async () => ({ url: 'blob:video', revoke: jest.fn() }));
    const displaySet = createDisplaySet({ directURL: () => RENDERED_URL, renderedURL });

    await Promise.all([displaySet.load(), displaySet.load()]);

    expect(getViewportUrl(displaySet)).toBe('blob:video');
    expect(renderedURL).toHaveBeenCalledTimes(1);
    expect(renderedURL.mock.calls[0][0]).toMatchObject({ url: RENDERED_URL });
  });

  it('gives the viewport the resolved URL of bulk data', async () => {
    const displaySet = createDisplaySet({ directURL: async () => 'blob:bulkdata' });
    expect(getViewportUrl(displaySet)).toBeUndefined();

    await displaySet.load();

    expect(getViewportUrl(displaySet)).toBe('blob:bulkdata');
  });

  it.each([
    ['with', { renderedURL: async ({ url }) => ({ url }) }],
    ['without', {}],
  ])('retrieves bulk data again after it failed, %s renderedURL', async (_, retrieve) => {
    const directURL = jest
      .fn()
      .mockImplementationOnce(() => Promise.reject(new Error('offline')))
      .mockImplementationOnce(async () => 'blob:bulkdata');
    const displaySet = createDisplaySet({ directURL, ...retrieve });

    await expect(displaySet.load()).rejects.toThrow('offline');
    await displaySet.load();

    expect(getViewportUrl(displaySet)).toBe('blob:bulkdata');
    expect(directURL).toHaveBeenCalledTimes(2);
  });

  it('retrieves bulk data again when it failed before the first load', async () => {
    const directURL = jest
      .fn()
      .mockImplementationOnce(() => Promise.reject(new Error('offline')))
      .mockImplementationOnce(async () => 'blob:bulkdata');
    const displaySet = createDisplaySet({ directURL });
    // Let the request that the display set started fail.
    await new Promise(resolve => setTimeout(resolve));

    await displaySet.load();

    expect(getViewportUrl(displaySet)).toBe('blob:bulkdata');
    expect(directURL).toHaveBeenCalledTimes(2);
  });

  it('reports a video that cannot be retrieved, and retries it', async () => {
    const renderedURL = jest
      .fn()
      .mockResolvedValueOnce({ url: null })
      .mockResolvedValueOnce({ url: 'blob:retried' });
    const displaySet = createDisplaySet({ directURL: () => RENDERED_URL, renderedURL });

    await expect(displaySet.load()).rejects.toThrow('Unable to retrieve the video');
    await displaySet.load();

    expect(getViewportUrl(displaySet)).toBe('blob:retried');
  });

  it('revokes the URL at the exit of the mode, and fetches the video again after it', async () => {
    const revoke = jest.fn();
    const renderedURL = jest
      .fn()
      .mockResolvedValueOnce({ url: 'blob:first', revoke })
      .mockResolvedValueOnce({ url: 'blob:second', revoke: jest.fn() });
    const displaySet = createDisplaySet({ directURL: () => RENDERED_URL, renderedURL });

    await displaySet.load();
    expect(revoke).not.toHaveBeenCalled();

    releaseVideoUrls();
    expect(revoke).toHaveBeenCalledTimes(1);

    await displaySet.load();
    expect(getViewportUrl(displaySet)).toBe('blob:second');
  });

  it('cancels a pending request at the exit of the mode', async () => {
    const revoke = jest.fn();
    let respond;
    const renderedURL = jest.fn(() => new Promise(resolve => (respond = resolve)));
    const displaySet = createDisplaySet({ directURL: () => RENDERED_URL, renderedURL });

    const loading = displaySet.load();
    // Let the request start.
    await new Promise(resolve => setTimeout(resolve));
    releaseVideoUrls();
    expect(renderedURL.mock.calls[0][1].signal.aborted).toBe(true);

    respond({ url: 'blob:late', revoke });
    await loading;

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(getViewportUrl(displaySet)).toBe(RENDERED_URL);
  });
});
