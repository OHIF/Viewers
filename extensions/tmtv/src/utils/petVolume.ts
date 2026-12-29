import { cache, metaData, utilities as csUtils, type Types } from '@cornerstonejs/core';

/**
 * The unit of the values of a PET. `mixed`: its images are not on one scale, so
 * no range and no fraction of a maximum means the same in all of them.
 */
export type PetUnit = 'SUV' | 'native' | 'mixed';

/**
 * The cached volume of a display set: the volume that its registration names,
 * which every pane that reconstructs it shares, else one that holds its images.
 */
export function getDisplaySetVolume(
  displaySet: AppTypes.DisplaySet | undefined
): Types.IImageVolume | undefined {
  if (!displaySet) {
    return undefined;
  }
  const registered = displaySet.volumeId && cache.getVolume(displaySet.volumeId);
  if (registered) {
    return registered;
  }
  const firstImageId = displaySet.imageIds?.[0];
  return firstImageId ? cache.getVolumeContainingImageId(firstImageId)?.volume : undefined;
}

/** A factor to SUV, or 0 for none that can be used. */
const factorOf = (scaling: { suvbw?: unknown } | undefined): number =>
  typeof scaling?.suvbw === 'number' && Number.isFinite(scaling.suvbw) && scaling.suvbw > 0
    ? scaling.suvbw
    : 0;

/**
 * The unit of the pixels of a PET. An image in the cache keeps the factor that
 * the loader used, whatever the metadata say now; the others get the factor of
 * the metadata when they load. A volume that an application made states its
 * unit itself, in `scaling`.
 */
export function getPetUnit(imageIds: string[] = [], volume?: Types.IImageVolume): PetUnit {
  const units = new Set<PetUnit>();
  for (const imageId of imageIds) {
    const current = factorOf(metaData.get('scalingModule', imageId));
    const image = cache.getImage(imageId);
    const used = !image
      ? current
      : csUtils.isPTPrescaledWithSUV(image)
        ? image.preScale.scalingParameters.suvbw
        : 0;
    if (used && used !== current) {
      // In SUV, by the factor of other patient data than those of now.
      return 'mixed';
    }
    units.add(used ? 'SUV' : 'native');
  }
  if (factorOf(volume?.scaling?.PT as { suvbw?: unknown } | undefined)) {
    return 'SUV';
  }
  return units.size > 1 ? 'mixed' : units.has('SUV') ? 'SUV' : 'native';
}
