import { PlanarViewport, StreamingDynamicImageVolume, cache } from '@cornerstonejs/core';
import type { Types, VolumeViewport3D } from '@cornerstonejs/core';

type ImageViewport = PlanarViewport | VolumeViewport3D;

/** Select by mounted layer identity. Never substitute the base image for a missing fusion layer. */
export function getHistogramSource(viewport: ImageViewport | undefined, displaySetId: string) {
  const volumeId = viewport
    ?.getVolumeIds({ includeSegmentations: false })
    .find(id => viewport.getDisplaySetIdForVolumeId(id) === displaySetId);
  if (volumeId) {
    const volume = cache.getVolume(volumeId);
    if (!volume) {
      return;
    }
    const group =
      volume instanceof StreamingDynamicImageVolume
        ? (viewport.getViewState().dimensionGroupNumber ?? volume.dimensionGroupNumber)
        : undefined;
    return { volume, group, imageId: undefined };
  }
  if (viewport instanceof PlanarViewport && viewport.getSourceDisplaySetId() === displaySetId) {
    const imageId = viewport.getCurrentImageId();
    if (imageId) {
      return { imageId, volume: undefined, group: undefined };
    }
  }
}

export function readScalarData(volume: Types.IImageVolume, group?: number) {
  const manager = volume.voxelManager;
  if (manager?.numberOfComponents !== 1) {
    return;
  }
  if (volume instanceof StreamingDynamicImageVolume) {
    // Dynamic voxel managers expose the group reader in addition to IVoxelManager.
    // Do not move the shared volume to a different phase to read this pane's data.
    if (!group || !volume.isDimensionGroupLoaded(group)) {
      return;
    }
    const dynamic = manager as typeof manager & {
      getDimensionGroupScalarData(group: number): ArrayLike<number>;
    };
    return dynamic.getDimensionGroupScalarData(group);
  }
  if (!volume.loadStatus || volume.loadStatus.loaded === true) {
    return manager.getCompleteScalarDataArray?.();
  }
}
