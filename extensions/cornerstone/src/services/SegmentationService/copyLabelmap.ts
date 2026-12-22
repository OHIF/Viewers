import { cache, Enums as csEnums, imageLoader, type Types as csTypes } from '@cornerstonejs/core';
import type { Types as cstTypes } from '@cornerstonejs/tools';
import type { LabelmapLayer, SegmentBinding } from './segAssembly';

type PixelArray = csTypes.PixelDataTypedArray;

/**
 * Copy the labelmap layers of a segmentation into new frames that the copy
 * owns. Each layer keeps its referenced images, its segment bindings and its
 * label values. A primary layer has room to grow past 255 segments.
 * Other arrays keep their width and RLE frames stay RLE.
 *
 * Returns the labelmap data for the copy's `addSegmentations` call and every
 * frame id it allocated, so the owner can release them.
 */
export function copyLabelmapData(
  source: cstTypes.Segmentation,
  copyId: string
): { data: cstTypes.LabelmapSegmentationData; imageIds: string[] } {
  const labelmap = source.representationData?.Labelmap;
  if (!labelmap) {
    throw new Error(`Segmentation ${source.segmentationId} has no labelmap to copy`);
  }

  const layers = labelmap.labelmaps && Object.values(labelmap.labelmaps);
  const sourceLayers: LabelmapLayer[] = layers?.length
    ? layers
    : [
        {
          labelmapId: labelmap.primaryLabelmapId ?? 'primary',
          storageKind: labelmap.volumeId && !labelmap.imageIds ? 'volume' : 'stack',
          imageIds: labelmap.imageIds,
          volumeId: labelmap.volumeId,
          referencedImageIds: labelmap.referencedImageIds,
        },
      ];

  // New segments are bound to the primary layer by Cornerstone Tools.
  const primaryId = labelmap.primaryLabelmapId ?? sourceLayers[0].labelmapId;
  const allocated: string[] = [];
  const layerIds = new Map<string, string>();
  const labelmaps: Record<string, LabelmapLayer> = {};
  try {
    sourceLayers.forEach((layer, index) => {
      const labelmapId = `${copyId}-layer-${index}`;
      layerIds.set(layer.labelmapId, labelmapId);
      const { imageIds, referencedImageIds } = framesOf(layer, labelmap);
      const copied = imageIds.map((imageId, frame) =>
        copyFrame(imageId, referencedImageIds[frame], allocated, layer.labelmapId === primaryId)
      );
      labelmaps[labelmapId] = {
        labelmapId,
        storageKind: 'stack',
        imageIds: copied,
        referencedImageIds: [...referencedImageIds],
      };
    });
  } catch (error) {
    releaseImages(allocated);
    throw error;
  }

  const segmentBindings: Record<number, SegmentBinding> = {};
  for (const [segmentIndex, binding] of Object.entries(labelmap.segmentBindings ?? {})) {
    const labelmapId = layerIds.get(binding.labelmapId);
    if (labelmapId) {
      segmentBindings[Number(segmentIndex)] = { labelmapId, labelValue: binding.labelValue };
    }
  }

  const primary =
    (labelmap.primaryLabelmapId && layerIds.get(labelmap.primaryLabelmapId)) ??
    Object.keys(labelmaps)[0];

  return {
    data: { primaryLabelmapId: primary, labelmaps, segmentBindings },
    imageIds: allocated,
  };
}

function framesOf(
  layer: LabelmapLayer,
  labelmap: cstTypes.LabelmapSegmentationData
): { imageIds: string[]; referencedImageIds: string[] } {
  const volume = layer.volumeId ? cache.getVolume(layer.volumeId) : undefined;
  const imageIds = layer.imageIds ?? volume?.imageIds;
  const referencedImageIds =
    layer.referencedImageIds ?? labelmap.referencedImageIds ?? volume?.referencedImageIds;
  if (!imageIds?.length || !referencedImageIds?.length) {
    throw new Error(
      `Labelmap layer ${layer.labelmapId} has no image frames to copy; ` +
        'a working copy needs a labelmap backed by images'
    );
  }
  if (imageIds.length !== referencedImageIds.length) {
    throw new Error(
      `Labelmap layer ${layer.labelmapId} has ${imageIds.length} frames for ` +
        `${referencedImageIds.length} referenced images`
    );
  }
  return { imageIds, referencedImageIds };
}

function copyFrame(
  imageId: string,
  referencedImageId: string,
  allocated: string[],
  widen: boolean
): string {
  const image = cache.getImage(imageId);
  const from = image?.voxelManager as csTypes.IVoxelManager<number> | undefined;
  if (!from) {
    throw new Error(`Labelmap frame ${imageId} is not in the cache`);
  }
  // Expand at most one compressed frame. Its typed array also tells us how
  // wide a non-primary layer needs to be, including a 16-bit RLE source.
  const live = from.getWritableScalarData?.() as PixelArray | undefined;
  const pixels = live ?? from.getScalarData();
  const type =
    widen && pixels instanceof Uint8Array
      ? 'Uint16Array'
      : (pixels.constructor.name as csTypes.PixelDataTypedArrayString);
  const copy = imageLoader.createAndCacheDerivedImage(referencedImageId, {
    targetBuffer: { type },
    voxelRepresentation: live
      ? imageLoader.getDefaultLabelmapVoxelRepresentation()
      : csEnums.VoxelManagerEnum.RLE,
  });
  allocated.push(copy.imageId);
  const to = copy.voxelManager as csTypes.IVoxelManager<number>;
  const target = to.getWritableScalarData?.() as PixelArray | undefined;
  if (target && target.length === pixels.length) {
    target.set(pixels);
  } else {
    to.setFromScalarData(pixels);
  }
  return copy.imageId;
}

/** Drop frames this session created. A frame already gone is skipped. */
export function releaseImages(imageIds: Iterable<string>): void {
  for (const imageId of imageIds) {
    if (!cache.getImageLoadObject(imageId) && !cache.getImage(imageId)) {
      continue;
    }
    try {
      cache.removeImageLoadObject(imageId, { force: true });
    } catch (error) {
      console.warn(`Could not release labelmap frame ${imageId}`, error);
    }
  }
}
