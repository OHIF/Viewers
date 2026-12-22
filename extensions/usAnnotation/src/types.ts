import type { Types as csTypes } from '@cornerstonejs/core';

/** A viewport that shows the images of an image id list: a planar or a video viewport. */
export type ImageListViewport = csTypes.IViewport & {
  getCurrentImageId(): string | undefined;
  getImageIds(): string[];
};

export function isImageListViewport(
  viewport: csTypes.IViewport | null
): viewport is ImageListViewport {
  return Boolean(
    viewport &&
      !viewport.isDestroyed &&
      'getCurrentImageId' in viewport &&
      typeof viewport.getCurrentImageId === 'function' &&
      'getImageIds' in viewport &&
      typeof viewport.getImageIds === 'function'
  );
}
