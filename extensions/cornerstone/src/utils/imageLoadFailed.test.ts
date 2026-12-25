/** The file manager, the file reader and the load events are the real ones. */
import { Enums, eventTarget, imageLoader } from '@cornerstonejs/core';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import { errorHandler } from '@ohif/core';

import { onImageLoadFailed } from './imageLoadFailed';

// The package entry imports the codecs, which jest cannot load.
jest.mock('@cornerstonejs/dicom-image-loader', () => {
  const real = (name: string) =>
    jest.requireActual(`@cornerstonejs/dicom-image-loader/imageLoader/wadouri/${name}.js`).default;
  return {
    __esModule: true,
    default: {
      wadouri: { fileManager: real('fileManager'), loadFileRequest: real('loadFileRequest') },
    },
  };
});

const { fileManager, loadFileRequest } = dicomImageLoader.wadouri;
const { IMAGE_LOAD_FAILED } = Enums.Events;
const handler = jest.fn();

/** Loads an image that fails, and waits for Cornerstone to say so. */
async function fail(imageId: string, meanwhile?: () => void) {
  const failed = new Promise(resolve =>
    eventTarget.addEventListenerOnce(IMAGE_LOAD_FAILED, resolve)
  );
  const loading = imageLoader.loadImage(imageId).catch((error: unknown) => error);
  meanwhile?.();
  await Promise.all([loading, failed]);
  return loading;
}

describe('a failed image load', () => {
  const notAPicture = new Error('dicomParser.readPart10Header: DICM prefix not found');
  const unauthorized = Object.assign(new Error('request failed'), { status: 401 });

  beforeAll(() => {
    imageLoader.registerImageLoader('dicomfile', (imageId: string) => ({
      promise: loadFileRequest(imageId).then(() => Promise.reject(notAPicture)),
    }));
    imageLoader.registerImageLoader('wadors', () => ({ promise: Promise.reject(unauthorized) }));
    eventTarget.addEventListener(IMAGE_LOAD_FAILED, onImageLoadFailed);
  });
  afterAll(() => eventTarget.removeEventListener(IMAGE_LOAD_FAILED, onImageLoadFailed));

  beforeEach(() => {
    handler.mockClear();
    jest.spyOn(errorHandler, 'getHTTPErrorHandler').mockReturnValue(handler);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('of a server reaches the HTTP error handler of the site, with its status', async () => {
    await fail('wadors:https://pacs/studies/1/series/2/instances/3/frames/1');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(unauthorized);
  });

  it.each(['', '&frame=2'])(
    'of a local file%s is nothing to report when the study was closed, before or during the read',
    async frame => {
      const before = fileManager.add(new Blob(['x']));
      const during = fileManager.add(new Blob(['x']));
      const close = (id: string) => fileManager.remove(Number(id.slice('dicomfile:'.length)));

      close(before);
      expect(await fail(before + frame)).toEqual(
        expect.objectContaining({ message: expect.stringContaining('There is no file') })
      );
      expect(await fail(during + frame, () => close(during))).toBe(notAPicture);

      expect(handler).not.toHaveBeenCalled();
      expect(console.warn).not.toHaveBeenCalled();
    }
  );

  it('of a local file that is still open is reported, but not as an HTTP error', async () => {
    const imageId = fileManager.add(new Blob(['x']));
    await fail(imageId);
    expect(handler).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(imageId), notAPicture);
  });

  it('is harmless where the site has no handler', async () => {
    (errorHandler.getHTTPErrorHandler as jest.Mock).mockReturnValue(null);
    await expect(fail('wadors:https://pacs/other')).resolves.toBe(unauthorized);
  });
});
