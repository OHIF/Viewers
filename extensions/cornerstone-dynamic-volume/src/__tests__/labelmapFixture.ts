import {
  cache,
  imageLoader,
  metaData,
  type StreamingDynamicImageVolume,
} from '@cornerstonejs/core';
import {
  Enums as cstEnums,
  segmentation as cstSegmentation,
  utilities as cstUtils,
} from '@cornerstonejs/tools';

import { COLUMNS, FRAME_LENGTH, ROWS } from './dynamicVolumeFixture';

/**
 * Labelmap segmentations of Cornerstone over the 4D volume of
 * `dynamicVolumeFixture`, as OHIF makes one for every dimension group: a
 * labelmap image derived from each image of one group. A labelmap can be
 * moved off the grid of the volume, as one drawn over another series is.
 */

/** The shift along x of the plane of a labelmap image, in mm, by labelmap image. */
const shiftedPlanes = new Map<string, number>();
let providersAdded = false;

function addProviders() {
  if (providersAdded) {
    return;
  }
  providersAdded = true;
  metaData.addProvider((type: string, imageId: string) => {
    if (type !== 'imagePlaneModule' || !shiftedPlanes.has(imageId)) {
      return undefined;
    }
    const referencedImageId = (cache.getImage(imageId) as { referencedImageId?: string })
      ?.referencedImageId;
    const plane = metaData.get('imagePlaneModule', referencedImageId);
    const [x, y, z] = plane.imagePositionPatient;
    return { ...plane, imagePositionPatient: [x + shiftedPlanes.get(imageId), y, z] };
  }, 20000);
  // Cornerstone makes a volume of images of one series, as a study gives them.
  metaData.addProvider(
    (type: string, imageId: string) =>
      type === 'generalSeriesModule' && /^(fixture4d|derived):/.test(imageId)
        ? { modality: 'PT', seriesInstanceUID: 'fixture-series' }
        : undefined,
    -1000
  );
}

const segmentationIds: string[] = [];
const labelmapImageIds: string[] = [];

/** Adds a labelmap segmentation over the images of one dimension group of a 4D volume. */
export function addLabelmap(
  volume: StreamingDynamicImageVolume,
  segmentationId: string,
  {
    label = 'Lesion',
    segments = { 1: { label: 'Segment 1' } },
    dimensionGroupNumber = 2,
    shift = 0,
    source,
  }: {
    label?: string;
    segments?: Record<number, { label: string }>;
    dimensionGroupNumber?: number;
    /** How far along x the labelmap is from the grid of the volume, in mm. */
    shift?: number;
    source?: { displaySetId: string };
  } = {}
) {
  addProviders();
  const referencedImageIds = volume.getDimensionGroupImageIds(dimensionGroupNumber);
  const imageIds = imageLoader
    .createAndCacheDerivedImages(referencedImageIds, { targetBuffer: { type: 'Uint16Array' } })
    .map(image => image.imageId);
  labelmapImageIds.push(...imageIds);
  if (shift) {
    imageIds.forEach(imageId => shiftedPlanes.set(imageId, shift));
  }
  cstSegmentation.addSegmentations([
    {
      segmentationId,
      label,
      segments,
      source,
      representation: {
        type: cstEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds, referencedImageIds },
      },
    } as never,
  ]);
  segmentationIds.push(segmentationId);
  return cstSegmentation.state.getSegmentation(segmentationId);
}

/** Paints voxels of a segment, by index on the grid of the 4D volume, where Cornerstone keeps the segment. */
export function paint(segmentationId: string, segmentIndex: number, indices: number[]) {
  const segmentation = cstSegmentation.state.getSegmentation(segmentationId);
  const label = cstSegmentation.helpers.getLabelValueForSegment(segmentation, segmentIndex);
  const mask = cstUtils.segmentation.getOrCreateSegmentationVolume(segmentationId, segmentIndex);
  indices.forEach(index => mask.voxelManager.setAtIndex(index, label));
}

/** The IJK of an index of the grid of the 4D volume. */
export const ijkOf = (index: number) => [
  index % COLUMNS,
  Math.floor(index / COLUMNS) % ROWS,
  Math.floor(index / FRAME_LENGTH),
];

/** Removes the labelmaps that the tests added, and their images. */
export function removeLabelmaps() {
  segmentationIds.splice(0).forEach(segmentationId => {
    const volume = cstUtils.segmentation.getOrCreateSegmentationVolume(segmentationId);
    cstSegmentation.removeSegmentation(segmentationId);
    if (volume && cache.getVolume(volume.volumeId)) {
      cache.removeVolumeLoadObject(volume.volumeId);
    }
  });
  labelmapImageIds.splice(0).forEach(imageId => {
    if (cache.getImageLoadObject(imageId) || cache.getImage(imageId)) {
      cache.removeImageLoadObject(imageId, { force: true });
    }
  });
  shiftedPlanes.clear();
}
