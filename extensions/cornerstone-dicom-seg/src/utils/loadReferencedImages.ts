import { cache, imageLoader } from '@cornerstonejs/core';
import type { Types as cstTypes } from '@cornerstonejs/tools';
import { utils as cornerstoneUtils } from '@ohif/extension-cornerstone';

/**
 * The source image ids that generateSegmentation resolves, matching its two
 * export branches: a multi-layer labelmap uses the referenced series of the
 * first layer, a single-layer labelmap the references of its exported images.
 */
function getExportReferencedImageIds(labelmapData: cstTypes.LabelmapSegmentationData): string[] {
  const layers = Object.values(labelmapData.labelmaps ?? {});
  if (layers.length > 1) {
    return layers[0].referencedImageIds ?? labelmapData.referencedImageIds ?? [];
  }
  return cornerstoneUtils
    .getSingleLayerExportSource(labelmapData)
    .imageIds.map(imageId => cache.getImage(imageId)?.referencedImageId);
}

/**
 * Loads the referenced source images of a labelmap that are not in the cache.
 * generateSegmentation needs all of them, and a user can save or download a
 * SEG before the series has fully loaded. When images are missing, the
 * optional `uiNotificationService` tells the user that the save waits for
 * them, and that it did not start when one of them fails to load.
 */
export async function loadReferencedImages(
  labelmapData?: cstTypes.LabelmapSegmentationData,
  uiNotificationService?: AppTypes.UINotificationService
): Promise<void> {
  if (!labelmapData) {
    return;
  }
  const missingImageIds = [...new Set(getExportReferencedImageIds(labelmapData))].filter(
    imageId => imageId && !cache.getImage(imageId)
  );
  // loadAndCacheImages throws for an empty array.
  if (!missingImageIds.length) {
    return;
  }
  const loadingId = uiNotificationService?.show({
    title: 'DICOM SEG',
    message: `Loading ${missingImageIds.length} source images before the SEG is created.`,
    type: 'info',
  });
  try {
    await Promise.all(imageLoader.loadAndCacheImages(missingImageIds));
  } catch (error) {
    if (loadingId) {
      uiNotificationService.hide(loadingId);
    }
    uiNotificationService?.show({
      title: 'DICOM SEG',
      message: 'The SEG was not created: its source images failed to load.',
      type: 'error',
    });
    throw error;
  }
}
