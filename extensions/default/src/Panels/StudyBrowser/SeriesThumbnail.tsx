import React, { useEffect, useState } from 'react';
import { utilities } from '@cornerstonejs/core';
import { getImageIdForThumbnail } from '../../displaySetSplitting/imageDisplaySet';

async function getImageSrc(imageId: string) {
  const canvas = document.createElement('canvas');
  await utilities.loadImageToCanvas({ canvas, imageId, thumbnail: true });
  return canvas.toDataURL();
}

async function getThumbnail(displaySet: AppTypes.DisplaySet, signal: AbortSignal) {
  const src = await displaySet.getThumbnailSrc?.({ getImageSrc, signal });
  if (src || signal.aborted) {
    return src;
  }
  const imageId = getImageIdForThumbnail(displaySet, displaySet.imageIds ?? []);
  return imageId && getImageSrc(imageId);
}

/** Request images only while their series is visible in the thumbnail tray. */
export function SeriesThumbnail({ displaySet }: { displaySet: AppTypes.DisplaySet }) {
  const [preview, setPreview] = useState<{ source: AppTypes.DisplaySet; url: string }>();
  const src = preview?.source === displaySet ? preview.url : undefined;
  useEffect(() => {
    const controller = new AbortController();
    let objectURL: string | undefined;
    getThumbnail(displaySet, controller.signal)
      .then(url => {
        if (url?.startsWith('blob:')) {
          if (controller.signal.aborted) {
            URL.revokeObjectURL(url);
            return;
          }
          objectURL = url;
        }
        if (url && !controller.signal.aborted) {
          setPreview({ source: displaySet, url });
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          console.warn('Could not load thumbnail', error);
        }
      });
    return () => {
      controller.abort();
      if (objectURL) {
        URL.revokeObjectURL(objectURL);
      }
    };
  }, [displaySet]);
  return src ? (
    <img
      src={src}
      alt={displaySet.SeriesDescription ?? ''}
      crossOrigin="anonymous"
      className="h-full w-full rounded object-contain"
      onError={() => setPreview(undefined)}
    />
  ) : null;
}
