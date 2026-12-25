import { cache, Enums } from '@cornerstonejs/core';
import type { StreamingDynamicImageVolume, Types as csTypes } from '@cornerstonejs/core';

/**
 * How far the load of a volume, or of one dimension group of it, is:
 * - `complete`: every image is in at full resolution, and still there, or the
 *   volume holds its voxels itself.
 * - `idle`: no load has started. A stack can have some of its images already.
 * - `loading`: a load runs, the first one or a retry.
 * - `stopped`: the load was cancelled. The next pane that mounts the volume
 *   goes on with it.
 * - `incomplete`: a load ended without some or all of the images, or an image
 *   left the cache after it. Waiting does not bring them; a pane that mounts
 *   the volume again asks for them again.
 */
export type VolumeLoadState = 'complete' | 'idle' | 'loading' | 'stopped' | 'incomplete';

/** The volumes whose load ended, by object: another volume under the same id has a load of its own. */
const endedLoads = new WeakSet<object>();

/**
 * Notes that the load of a volume ended, with all of its images or without
 * some. `loadStatus` is the same for a volume that never started and for one of
 * which every image failed, so only `IMAGE_VOLUME_LOADING_COMPLETED` tells them
 * apart, and it is not repeated. The statistics handler of a mode notes it,
 * from the entry of the mode, before a pane mounts a volume, to its exit, and
 * the viewport service while it has panes: whichever hears of it first.
 */
export function noteVolumeLoadEnded(volume: csTypes.IImageVolume): void {
  endedLoads.add(volume);
}

/** A volume as a 4D one, when a dimension group of it is asked for. */
function asDynamic(
  volume: csTypes.IImageVolume,
  dimensionGroupNumber: number | undefined
): StreamingDynamicImageVolume | undefined {
  return dimensionGroupNumber && volume.isDynamicVolume?.()
    ? (volume as unknown as StreamingDynamicImageVolume)
    : undefined;
}

/** Whether the voxels of a volume are those of its cached images, not a buffer of its own. */
const readsCache = (volume: csTypes.IImageVolume) => !!volume.voxelManager?.invalidateSlice;

/**
 * Whether every image of a volume is in, as `isDimensionGroupLoaded` tells of
 * the images of one group. The quality that the volume recorded is not enough:
 * after its load it does not hear of an image that leaves the cache, and its
 * voxels are those of the cached images, unless it holds them itself.
 */
function hasEveryImage(volume: csTypes.IImageVolume): boolean {
  const { FULL_RESOLUTION } = Enums.ImageQualityStatus;
  const isCached = readsCache(volume);
  return volume.imageIds.every(
    (imageId, index) =>
      volume.getImageQuality(index) === FULL_RESOLUTION &&
      (!isCached || !!cache.getImage(imageId, FULL_RESOLUTION))
  );
}

/**
 * The state of the load of a volume. With a dimension group of a 4D volume,
 * only the images of that group have to be in for `complete`: the others can
 * still load, or have failed.
 */
export function getVolumeLoadState(
  volume: csTypes.IImageVolume,
  dimensionGroupNumber?: number
): VolumeLoadState {
  const status = volume.loadStatus;
  if (!status) {
    return 'complete';
  }
  const dynamic = asDynamic(volume, dimensionGroupNumber);
  if (dynamic ? dynamic.isDimensionGroupLoaded(dimensionGroupNumber) : hasEveryImage(volume)) {
    return 'complete';
  }
  if (status.loading) {
    return 'loading';
  }
  if (status.cancelled) {
    return 'stopped';
  }
  // A volume records the quality of an image only when its own load delivers it.
  return endedLoads.has(volume) ||
    volume.imageIds.some((_, index) => !!volume.getImageQuality(index))
    ? 'incomplete'
    : 'idle';
}

/**
 * What the image volumes of a pane lack now that their loads ended: `all` when
 * no image of any of them is in, `some` when a part is there. Undefined for a
 * volume that is complete, still loads, was cancelled or never started.
 */
export function getMissingImages(volumes: csTypes.IImageVolume[]): 'some' | 'all' | undefined {
  const incomplete = volumes.filter(volume => getVolumeLoadState(volume) === 'incomplete');
  if (!incomplete.length) {
    return undefined;
  }
  // A volume still records the quality of an image that left the cache.
  const hasImage = incomplete.some(volume => {
    const isCached = readsCache(volume);
    return volume.imageIds.some(
      (imageId, index) =>
        !!volume.getImageQuality(index) && (!isCached || !!cache.getImageQuality(imageId))
    );
  });
  return hasImage || incomplete.length < volumes.length ? 'some' : 'all';
}

/**
 * Whether a dimension group of a 4D volume has no image of one of the slices
 * `first` to `last` of the grid. No load brings its values: they read as zeros.
 */
export function lacksSlices(
  volume: csTypes.IImageVolume,
  dimensionGroupNumber: number | undefined,
  [first, last]: readonly number[] = [0, volume.dimensions?.[2] - 1]
): boolean {
  const slices = asDynamic(volume, dimensionGroupNumber)?.getDimensionGroupSliceImageIds(
    dimensionGroupNumber
  );
  // The list has holes, which `includes` finds and `some` skips.
  return !!slices?.slice(Math.max(0, Math.floor(first)), Math.ceil(last) + 1).includes(undefined);
}
