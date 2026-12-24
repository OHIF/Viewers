import { metaData, utilities as csUtils } from '@cornerstonejs/core';

/** Whether a mask on these images has a shape of its own in each dimension group. */
export const hasImagesOfEachGroup = (imageIds: string[] | undefined): boolean =>
  !!imageIds?.length && !!csUtils.getImageDimensionGroup(imageIds, imageIds[0]);

/** One image for each position belongs to every dimension group. False while a header is missing. */
export function isSharedByGroups(imageIds: string[]): boolean {
  const positions = imageIds.map(
    imageId => metaData.get('imagePlaneModule', imageId)?.imagePositionPatient
  );
  return positions.every(Boolean) && new Set(positions.map(String)).size === positions.length;
}

/**
 * Whether all dimension groups of a 4D series share the shape of each segment of a mask.
 * A group that Cornerstone knows takes precedence over the positions of the images.
 */
export function hasSharedShapes(
  mask: AppTypes.Segmentation.SegmentationData | undefined,
  source: { isDynamicVolume?: boolean } | undefined
): boolean {
  const imageIds = mask?.representationData?.Labelmap?.referencedImageIds;
  return (
    !!source?.isDynamicVolume &&
    !!imageIds?.length &&
    !hasImagesOfEachGroup(imageIds) &&
    isSharedByGroups(imageIds)
  );
}
