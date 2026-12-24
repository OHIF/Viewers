import {
  cache,
  utilities as csUtils,
  volumeLoader,
  type Enums,
  type Types,
} from '@cornerstonejs/core';
import { utilities as cstUtils } from '@cornerstonejs/tools';
import { derivedDisplaySets } from '@ohif/core';

import {
  getDynamicVolume,
  getIncompleteDimensionGroups,
  getMissingDimensionGroups,
  hasMixedUnits,
  type DynamicVolume,
} from './dynamicVolume';

/** The volume loader scheme of a computed volume: one static volume of the geometry of a dimension group. */
const COMPUTED_VOLUME_LOADER_SCHEMA = 'cornerstoneStreamingImageVolume';

/** The image SOP class handler: a pane mounts a computed image like a series of images. */
const IMAGE_SOP_CLASS_HANDLER_ID = '@ohif/extension-default.sopClassHandlerModule.image';

export type ComputedImageOperation = `${Enums.GenerateImageType}`;

/**
 * The display set of a computed image: a derived display set that a pane
 * mounts by `volumeId`, the computed volume in the cache, whose images are
 * `imageIds`. `isLoaded` says whether the cache holds that volume and each of
 * its images now; `load` makes them again when it does not.
 */
export type ComputedDisplaySet = AppTypes.DisplaySet & {
  volumeId: string;
  imageIds: string[];
};

/** What the values of a computed image are: an operation over dimension groups of its 4D series. */
type Recipe = {
  operation: ComputedImageOperation;
  dimensionGroupNumbers: number[];
};

/**
 * What the extension keeps of a computed image that it made: the catalog it
 * was made in, the 4D row that its values are computed from, the recipe of
 * its current values (never the values: the volume holds them), and the
 * volume and the images that it made in the cache, its own to free.
 */
type ComputedImage = Recipe & {
  displaySetService: AppTypes.DisplaySetService;
  /** That very row: another display set put under its UID is another source. */
  dynamicDisplaySet: AppTypes.DisplaySet;
  dynamicDisplaySetInstanceUID: string;
  volumeId: string;
  imageIds: string[];
  /** The order of creation: the latest computed image of a 4D series in a catalog is its computed image. */
  serial: number;
};

/**
 * The computed images that the extension made, by their row: only those very
 * objects, so that another display set put under the UID of one (a copy of
 * its row included) is never taken for it. An entry lives as long as its row
 * object: a row that leaves the catalog and comes back keeps its recipe.
 */
const computedImages = new WeakMap<AppTypes.DisplaySet, ComputedImage>();
let lastSerial = 0;

/** The computed image of a row, when the row is one that the extension made. */
function computedImageOf(displaySet: AppTypes.DisplaySet | undefined): ComputedImage | undefined {
  return displaySet ? computedImages.get(displaySet) : undefined;
}

/** Whether the catalog of a computed image holds its row, and not another display set under its UID. */
function isInCatalog(displaySet: AppTypes.DisplaySet, computed: ComputedImage): boolean {
  return (
    computed.displaySetService.getDisplaySetByUID(displaySet.displaySetInstanceUID) === displaySet
  );
}

/**
 * The 4D row of a computed image, while its catalog holds that very row under
 * its UID. A display set that another owner put under that UID is another
 * source: it never makes the computed image again, writes into it, or takes
 * the segmentations drawn over it.
 */
function sourceOf(computed: ComputedImage): AppTypes.DisplaySet | undefined {
  const { displaySetService, dynamicDisplaySet, dynamicDisplaySetInstanceUID } = computed;
  return displaySetService.getDisplaySetByUID(dynamicDisplaySetInstanceUID) === dynamicDisplaySet
    ? dynamicDisplaySet
    : undefined;
}

/**
 * The computed image of a 4D display set in the catalog of a display set
 * service: the latest one that this extension made in that catalog from the
 * 4D row that the catalog holds under that UID, while the catalog holds both.
 * Undefined before the first computation, once its row left the catalog, and
 * once another display set took the UID of its 4D row; a row that comes back
 * is the computed image again. A viewer never finds the computed image of
 * another viewer, also of a 4D series of the same UID.
 */
export function getComputedDisplaySet(
  displaySetService: AppTypes.DisplaySetService,
  dynamicDisplaySetInstanceUID: string
): ComputedDisplaySet | undefined {
  let latest: { displaySet: ComputedDisplaySet; serial: number } | undefined;
  for (const displaySet of displaySetService.getActiveDisplaySets()) {
    const computed = computedImageOf(displaySet);
    if (
      computed?.displaySetService === displaySetService &&
      computed.dynamicDisplaySetInstanceUID === dynamicDisplaySetInstanceUID &&
      !!sourceOf(computed) &&
      isInCatalog(displaySet, computed) &&
      computed.serial > (latest?.serial ?? 0)
    ) {
      latest = { displaySet: displaySet as ComputedDisplaySet, serial: computed.serial };
    }
  }
  return latest?.displaySet;
}

/**
 * The dimension groups that an operation reads of a range: the two ends for
 * a difference, else every group of the range.
 */
export function dimensionGroupsOf(
  operation: ComputedImageOperation,
  [start, end]: number[]
): number[] {
  if (operation === 'SUBTRACT') {
    return [start, end];
  }
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

function describe({ operation, dimensionGroupNumbers }: Recipe): string {
  const first = dimensionGroupNumbers[0];
  const last = dimensionGroupNumbers[dimensionGroupNumbers.length - 1];
  return `${operation} ${first}-${last}`;
}

/**
 * Computes an image from dimension groups of a 4D display set - their sum,
 * their average, or the difference of the first and the last - into the
 * computed image of that display set in the catalog of `displaySetService`.
 *
 * The first computation makes the computed volume, of the geometry of one
 * dimension group, writes the values and the description, and only then adds
 * a display set of its own to the catalog, out of the thumbnail browser: it
 * is not a series. The service registers that display set in
 * `displaySetRegistry`, so that a pane mounts it by its UID (a layer of a
 * fusion included). Cornerstone's `generateImageFromTimeData` computes the
 * values from the dimension groups that the operation reads, whatever group
 * the 4D volume shows.
 *
 * A later computation writes into the same display set, and tells the
 * catalog (`notifyDisplaySetUpdated`): `pixels` when it wrote the same cached
 * volume, so that the panes draw the new values and the statistics of the
 * segmentations drawn over it are measured again; `remount` when the cache had
 * dropped the volume or an image of it, or the 4D volume has another grid
 * now, and the computation made the volume again under the same id with new
 * images, so that the panes that show it mount it again, keeping their
 * presentation. The display set and its UID stay either way: a segmentation
 * drawn over it keeps its source.
 *
 * The display set keeps the operation and the dimension groups of its values,
 * so that a pane that mounts it after the cache dropped its volume makes it
 * again on demand (its `load`); see {@link getComputedDisplaySet} for a row
 * that comes back to the catalog. Its `release`, which the service calls when
 * the row leaves the catalog (removed, replaced by another display set under
 * its UID, or at the end of the session), frees the volume and the images at
 * once. The computed images of one display set service are its own: a
 * computation or a session end in one viewer leaves those of another.
 *
 * @throws when the catalog does not hold `dynamicDisplaySet` under its UID
 *   (another display set took it), when the 4D volume is not in the cache,
 *   when a dimension group that the operation reads cannot be read yet
 *   (`getMissingDimensionGroups`) or has no image of a slice, when the images
 *   of a PET are on two scales, when a difference reads one group twice, or
 *   when Cornerstone refuses the operation (fewer than two groups); nothing is
 *   made or written then. Also when a listener of the new row removed it
 *   before the call returned.
 */
export function computeImageFromDimensionGroups({
  dynamicDisplaySet,
  operation,
  dimensionGroupNumbers,
  displaySetService,
}: {
  dynamicDisplaySet: AppTypes.DisplaySet;
  operation: ComputedImageOperation;
  dimensionGroupNumbers: number[];
  displaySetService: AppTypes.DisplaySetService;
}): ComputedDisplaySet {
  // A copy: the caller may change its array, the recipe must not.
  const recipe: Recipe = { operation, dimensionGroupNumbers: [...dimensionGroupNumbers] };
  const { displaySetInstanceUID: dynamicDisplaySetInstanceUID } = dynamicDisplaySet;
  // A row that another display set replaced names the volume of that one.
  if (displaySetService.getDisplaySetByUID(dynamicDisplaySetInstanceUID) !== dynamicDisplaySet) {
    throw new Error(`The 4D series ${dynamicDisplaySetInstanceUID} is not in the viewer`);
  }
  const dynamicVolume = getDynamicVolume(dynamicDisplaySet);
  if (!dynamicVolume) {
    throw new Error(`The 4D volume of ${dynamicDisplaySetInstanceUID} is not loaded yet`);
  }
  const values = computeValues(dynamicVolume, recipe);

  const displaySet = getComputedDisplaySet(displaySetService, dynamicDisplaySetInstanceUID);
  if (!displaySet) {
    return addComputedImage({
      dynamicDisplaySet,
      dynamicVolume,
      displaySetService,
      recipe,
      values,
    });
  }
  const change = writeValues(displaySet, dynamicVolume, recipe, values);
  // Last: a listener that computes again writes after this computation.
  displaySetService.notifyDisplaySetUpdated(displaySet.displaySetInstanceUID, change);
  return displaySet;
}

/**
 * The values of a recipe, computed from the 4D volume; nothing is written.
 *
 * @throws when a dimension group that it reads cannot be read now, or has no
 *   image of a slice: both read as zeros, so the values would be wrong. Also
 *   when the images of a PET are on two scales.
 */
function computeValues(dynamicVolume: DynamicVolume, recipe: Recipe): Float32Array {
  const { operation, dimensionGroupNumbers } = recipe;
  if (operation === 'SUBTRACT' && dimensionGroupNumbers[0] === dimensionGroupNumbers[1]) {
    throw new Error('A difference needs two different dimension groups');
  }
  const missing = getMissingDimensionGroups(dynamicVolume, dimensionGroupNumbers);
  if (missing.length) {
    throw new Error(`Dimension groups ${missing.join(', ')} have not loaded yet`);
  }
  const incomplete = getIncompleteDimensionGroups(dynamicVolume, dimensionGroupNumbers);
  if (incomplete.length) {
    throw new Error(
      `Dimension groups ${incomplete.join(', ')} have no image of some slices. Choose a range without them.`
    );
  }
  if (hasMixedUnits(dynamicVolume)) {
    throw new Error('Some images of the 4D series are in SUV and others are not');
  }
  return cstUtils.dynamicVolume.generateImageFromTimeData(
    dynamicVolume,
    operation as Enums.GenerateImageType,
    { dimensionGroupNumbers: [...dimensionGroupNumbers] }
  ) as Float32Array;
}

/**
 * Writes the values of a recipe into the volume of a computed image, makes
 * that volume again first when the cache does not hold it whole on the grid
 * of the 4D volume, and gives the row the description of the recipe.
 *
 * @returns `remount` when the volume was made again, else `pixels`.
 */
function writeValues(
  displaySet: ComputedDisplaySet,
  dynamicVolume: DynamicVolume,
  recipe: Recipe,
  values: Float32Array
): 'pixels' | 'remount' {
  const computed = computedImageOf(displaySet);
  let volume = heldVolume(computed);
  const remade = !volume || !isOnGridOf(volume, dynamicVolume);
  if (!volume || remade) {
    volume = makeVolume(displaySet, computed, dynamicVolume);
  }
  // Writes every voxel, slice by slice, into the images, and marks every slice modified.
  volume.voxelManager.setCompleteScalarDataArray(values);
  // The unit goes with the values: the 4D volume can have another one since the last computation.
  volume.scaling = dynamicVolume.scaling;
  volume.modified();
  computed.operation = recipe.operation;
  computed.dimensionGroupNumbers = recipe.dimensionGroupNumbers;
  displaySet.SeriesDescription = describe(recipe);
  return remade ? 'remount' : 'pixels';
}

/** The volume of a computed image, when the cache holds it and each of its images. */
function heldVolume({ volumeId, imageIds }: ComputedImage) {
  const volume = cache.getVolume(volumeId);
  return volume && imageIds.length && imageIds.every(imageId => !!cache.getImage(imageId))
    ? volume
    : undefined;
}

const GRID_KEYS = ['dimensions', 'spacing', 'origin', 'direction'] as const;

/**
 * Whether a computed volume has the grid of the 4D volume: else the values of
 * the 4D volume do not fit it, and writing them would cut them or pad zeros.
 */
function isOnGridOf(
  volume: Pick<Types.IImageVolume, (typeof GRID_KEYS)[number]>,
  dynamicVolume: DynamicVolume
): boolean {
  return GRID_KEYS.every(key => {
    const own = volume[key] as ArrayLike<number> | undefined;
    const theirs = dynamicVolume[key] as ArrayLike<number>;
    if (own?.length !== theirs.length) {
      return false;
    }
    for (let index = 0; index < theirs.length; index++) {
      if (own[index] !== theirs[index]) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Makes the volume of a computed image, under its id, with new images, on the
 * grid of the 4D volume: what is left of an earlier volume and its images
 * leaves the cache first.
 */
function makeVolume(
  displaySet: ComputedDisplaySet,
  computed: ComputedImage,
  dynamicVolume: DynamicVolume
) {
  freeCache(computed);
  const volume = volumeLoader.createAndCacheDerivedVolume(dynamicVolume.volumeId, {
    volumeId: computed.volumeId,
  });
  computed.imageIds = volume.imageIds;
  displaySet.imageIds = volume.imageIds;
  displaySet.numImageFrames = volume.imageIds.length;
  return volume;
}

/**
 * Makes the computed image of a 4D display set, with its values and its
 * description, and then adds its display set to the catalog of the display
 * set service, which registers it.
 */
function addComputedImage({
  dynamicDisplaySet,
  dynamicVolume,
  displaySetService,
  recipe,
  values,
}: {
  dynamicDisplaySet: AppTypes.DisplaySet;
  dynamicVolume: DynamicVolume;
  displaySetService: AppTypes.DisplaySetService;
  recipe: Recipe;
  values: Float32Array;
}): ComputedDisplaySet {
  const displaySetInstanceUID = csUtils.uuidv4();
  const volumeId = `${COMPUTED_VOLUME_LOADER_SCHEMA}:${displaySetInstanceUID}`;
  const displaySet: ComputedDisplaySet = {
    displaySetInstanceUID,
    StudyInstanceUID: dynamicDisplaySet.StudyInstanceUID,
    SeriesDescription: describe(recipe),
    SeriesNumber: dynamicDisplaySet.SeriesNumber,
    Modality: dynamicDisplaySet.Modality,
    FrameOfReferenceUID: dynamicDisplaySet.FrameOfReferenceUID,
    SOPClassHandlerId: IMAGE_SOP_CLASS_HANDLER_ID,
    volumeId,
    imageIds: [],
    numImageFrames: 0,
    instances: [],
    isReconstructable: true,
    isDerived: true,
    madeInClient: true,
    supportsWindowLevel: true,
    excludeFromThumbnailBrowser: true,
    load: loadComputedImage,
    release: releaseComputedImage,
  };
  Object.defineProperties(displaySet, {
    // Its 4D series, while the catalog holds the very row it is computed from:
    // the segmentations drawn over it are never read in another source.
    referencedDisplaySetInstanceUID: {
      configurable: true,
      enumerable: true,
      get(this: AppTypes.DisplaySet) {
        const computed = computedImageOf(this);
        return computed && sourceOf(computed) ? computed.dynamicDisplaySetInstanceUID : undefined;
      },
    },
    // Not enumerable: a copy of the row is not loaded, and its load refuses it.
    isLoaded: {
      configurable: true,
      enumerable: false,
      get(this: AppTypes.DisplaySet) {
        const computed = computedImageOf(this);
        return !!computed && !!heldVolume(computed);
      },
    },
  });
  const computed: ComputedImage = {
    ...recipe,
    displaySetService,
    dynamicDisplaySet,
    dynamicDisplaySetInstanceUID: dynamicDisplaySet.displaySetInstanceUID,
    volumeId,
    imageIds: [],
    serial: ++lastSerial,
  };
  computedImages.set(displaySet, computed);
  writeValues(displaySet, dynamicVolume, recipe, values);
  // The listeners of the new row may compute again, mount it, or remove it.
  displaySetService.addDisplaySets(displaySet);
  if (!isInCatalog(displaySet, computed)) {
    // A listener removed it (its release freed the cache), or the catalog refused it.
    freeCache(computed);
    throw new Error('The computed image was removed while it was made');
  }
  return displaySet;
}

/**
 * The `load` of a computed row, which the display set service calls before a
 * pane mounts the row while it is not loaded: when the cache dropped its
 * volume or an image of it, it makes the volume again from the 4D volume of
 * its 4D series, with the operation and the dimension groups of its values,
 * and tells the catalog (`remount`), so that a pane that still holds the
 * dropped volume mounts the new one. It runs after the turn of its caller.
 *
 * @throws (rejects) for a display set that the extension did not make (a copy
 *   of a row, for one), for a row that is not in its catalog, when the signal
 *   aborted, and when the 4D series, its volume or a dimension group that the
 *   values read is not there: it never makes values up.
 */
async function loadComputedImage(
  this: AppTypes.DisplaySet | undefined,
  { signal }: { signal?: AbortSignal } = {}
): Promise<void> {
  const displaySet = this as ComputedDisplaySet | undefined;
  await Promise.resolve();
  derivedDisplaySets.throwIfAborted(signal);
  const computed = computedImageOf(displaySet);
  if (!displaySet || !computed) {
    throw new Error(
      `The display set ${displaySet?.displaySetInstanceUID} is not a computed image of this viewer`
    );
  }
  const { displaySetService, dynamicDisplaySetInstanceUID } = computed;
  const { displaySetInstanceUID } = displaySet;
  if (!isInCatalog(displaySet, computed)) {
    throw new Error(`The computed image ${displaySetInstanceUID} is not in its viewer`);
  }
  if (heldVolume(computed)) {
    return;
  }
  const cannot = (reason: string) =>
    new Error(`The computed image ${describe(computed)} cannot be made again: ${reason}`);
  const dynamicDisplaySet = sourceOf(computed);
  if (!dynamicDisplaySet) {
    throw cannot(
      displaySetService.getDisplaySetByUID(dynamicDisplaySetInstanceUID)
        ? `its 4D series ${dynamicDisplaySetInstanceUID} was replaced by another display set`
        : `its 4D series ${dynamicDisplaySetInstanceUID} is not in the viewer`
    );
  }
  const dynamicVolume = getDynamicVolume(dynamicDisplaySet);
  if (!dynamicVolume) {
    throw cannot(`the 4D volume of ${dynamicDisplaySetInstanceUID} is not loaded`);
  }
  let values: Float32Array;
  try {
    values = computeValues(dynamicVolume, computed);
  } catch (error) {
    throw cannot(error instanceof Error ? error.message : String(error));
  }
  writeValues(displaySet, dynamicVolume, computed, values);
  displaySetService.notifyDisplaySetUpdated(displaySetInstanceUID, 'remount');
}

/**
 * The `release` of a computed row, which the display set service calls once
 * the row left the catalog: frees the volume and the images that it made. A
 * call for a row that its catalog holds (it came back) or for another object
 * frees nothing; a second call has nothing left to free.
 */
function releaseComputedImage(this: AppTypes.DisplaySet | undefined): void {
  const computed = computedImageOf(this);
  if (this && computed && !isInCatalog(this, computed)) {
    freeCache(computed);
  }
}

/** Frees what the cache holds of the volume and the images of a computed image. */
function freeCache({ volumeId, imageIds }: ComputedImage): void {
  if (cache.getVolumeLoadObject(volumeId) || cache.getVolume(volumeId)) {
    cache.removeVolumeLoadObject(volumeId);
  }
  for (const imageId of imageIds) {
    if (cache.getImageLoadObject(imageId) || cache.getImage(imageId)) {
      cache.removeImageLoadObject(imageId, { force: true });
    }
  }
}
