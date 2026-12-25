import { StreamingDynamicImageVolume } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { getVolumeLoadState, lacksSlices } from '../../utils/volumeLoadState';

/** Whether a histogram of a volume, or of one dimension group of a 4D volume, counts an image. */
export function countsImage(volume: Types.IImageVolume, group: number | undefined, id: string) {
  const imageIds =
    group && volume instanceof StreamingDynamicImageVolume
      ? volume.getDimensionGroupImageIds(group)
      : volume.imageIds;
  return imageIds.includes(id);
}

/**
 * The pixels of a volume, or of one dimension group of a 4D volume, for a
 * histogram: undefined until every image of it is in. A voxel without an image
 * reads as zero, which a histogram would count: also in a dimension group that
 * has no image of some slices.
 */
export function readScalarData(volume: Types.IImageVolume, group?: number) {
  const manager = volume.voxelManager;
  if (manager?.numberOfComponents !== 1) {
    return;
  }
  if (volume instanceof StreamingDynamicImageVolume) {
    // Dynamic voxel managers expose the group reader in addition to IVoxelManager.
    // Do not move the shared volume to a different phase to read this pane's data.
    if (!group || !volume.isDimensionGroupLoaded(group) || lacksSlices(volume, group)) {
      return;
    }
    const dynamic = manager as typeof manager & {
      getDimensionGroupScalarData(group: number): ArrayLike<number>;
    };
    return dynamic.getDimensionGroupScalarData(group);
  }
  if (getVolumeLoadState(volume) === 'complete') {
    return manager.getCompleteScalarDataArray?.();
  }
}
