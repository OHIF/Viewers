import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import type { Types } from '@cornerstonejs/core';
import { errorHandler } from '@ohif/core';

const LOCAL_FILE = 'dicomfile:';

/**
 * Hands a failed image request to the HTTP error handler of the site.
 *
 * A file from the reader's disk is no request and has no HTTP status. It also
 * fails when a mode exit closes it while it still loads, which is no error at
 * all. Any other local failure goes to the console, and its viewport shows it.
 */
export function onImageLoadFailed({
  detail: { imageId, error },
}: Pick<Types.EventTypes.ImageLoadedFailedEvent, 'detail'>) {
  if (imageId?.startsWith(LOCAL_FILE)) {
    // A number is never used again, so a missing file is a closed one.
    if (dicomImageLoader.wadouri.fileManager.get(parseInt(imageId.slice(LOCAL_FILE.length), 10))) {
      console.warn(`Could not load the local image ${imageId}`, error);
    }
    return;
  }
  const handler = errorHandler.getHTTPErrorHandler();
  if (typeof handler === 'function') {
    handler(error);
  }
}
