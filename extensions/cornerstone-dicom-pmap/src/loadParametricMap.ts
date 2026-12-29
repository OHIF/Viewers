import { derivedDisplaySets, getDisplaySetDataSource } from '@ohif/core';
import {
  cache,
  displaySetRegistry,
  Enums as csEnums,
  imageLoader,
  metaData,
  utilities as csUtils,
  volumeLoader,
} from '@cornerstonejs/core';

import {
  buildParametricMapVolume,
  readParametricMap,
  type MeasurementUnits,
  type RealWorldValueMapping,
  type SourceImage,
} from './parametricMap';

const LOG_PREFIX = '[PMAP load]';

export type LoadContext = {
  servicesManager: AppTypes.ServicesManager;
  extensionManager: AppTypes.ExtensionManager;
  getReferences: () => derivedDisplaySets.DerivedReferences;
};

/** What a loaded parametric map adds to its display set. */
export type ParametricMapFields = {
  /** The cached volume of the real-world values; the registry names it. */
  volumeId?: string;
  /** The units of the values, from the real-world value mapping. */
  units?: MeasurementUnits;
  /** The real-world value mappings of the map; the first one gives the values. */
  realWorldValueMappings?: RealWorldValueMapping[];
  /** The smallest and the largest value. */
  valueRange?: [number, number];
};

type Loaded = { displaySet: AppTypes.DisplaySet; volumeId: string; imageIds: string[] };

/** The parametric maps that this session loaded, by display set UID. */
const loadedMaps = new Map<string, Loaded>();

/**
 * The series and VOI LUT metadata of the images of the loaded maps, by image
 * id. A release removes the entries of its images: no fact of a released
 * image stays behind, as it would in `genericMetadataProvider`, which has no
 * removal.
 */
const imageMetadata = new Map<string, Record<string, unknown>>();

function parametricMapMetadataProvider(type: string, imageId: string): unknown {
  return typeof imageId === 'string' ? imageMetadata.get(imageId)?.[type] : undefined;
}

function setImageMetadata(imageId: string, modules: Record<string, unknown>): void {
  // Adding the same provider again does nothing.
  metaData.addProvider(parametricMapMetadataProvider, 10000);
  imageMetadata.set(imageId, modules);
}

export const getParametricMapVolumeId = (displaySetInstanceUID: string) =>
  `parametricMap:${displaySetInstanceUID}`;

/** Whether the volume of the map is in the cache and registered under its display set. */
export function isParametricMapLoaded(displaySet: AppTypes.DisplaySet): boolean {
  const { volumeId } = displaySet;
  return (
    loadedMaps.get(displaySet.displaySetInstanceUID)?.displaySet === displaySet &&
    !!volumeId &&
    !!cache.getVolume(volumeId) &&
    displaySetRegistry.get(displaySet.displaySetInstanceUID) === displaySet
  );
}

/**
 * Loads a parametric map as a scalar volume of real-world values over the
 * images of the display set it references. DisplaySetService registers
 * the resulting volumeId when this load completes.
 *
 * The values are the stored values through the Real World Value Mapping of
 * each frame (slope and intercept, or a LUT), in its units: nothing is scaled
 * for display. Each frame goes on the source image that it names (SOP
 * instance and frame), else on the one image at its position.
 *
 * - Idempotent: a loaded map is kept.
 * - Retryable: a failure leaves no state behind.
 * - Safe across sessions: when `signal` aborts, nothing is registered and the
 *   created images are released.
 */
export async function loadParametricMap(
  displaySet: AppTypes.DisplaySet,
  { servicesManager, extensionManager, getReferences }: LoadContext,
  { signal, onProgress }: AppTypes.DisplaySetLoadOptions = {}
): Promise<void> {
  const { displaySetService, uiNotificationService } = servicesManager.services;
  derivedDisplaySets.requireCurrentDisplaySet(displaySetService, displaySet, signal);
  const displaySetInstanceUID = displaySet.displaySetInstanceUID;
  const volumeId = getParametricMapVolumeId(displaySetInstanceUID);
  const fields = displaySet as AppTypes.DisplaySet & ParametricMapFields;
  if (
    loadedMaps.get(displaySetInstanceUID)?.displaySet === displaySet &&
    fields.volumeId === volumeId &&
    cache.getVolume(volumeId)
  ) {
    // The catalog also restores a missing registration for a cached map.
    return;
  }
  const report = (fraction: number) => {
    try {
      onProgress?.({ fraction });
    } catch (error) {
      console.warn(LOG_PREFIX, 'A progress callback failed', error);
    }
  };

  const what = `The parametric map "${displaySet.SeriesDescription || displaySet.SOPInstanceUID}"`;
  const referencedDisplaySet = derivedDisplaySets.requireOneReferencedDisplaySet(
    derivedDisplaySets.resolveReferencedDisplaySets(
      displaySet,
      getReferences(),
      displaySetService.getActiveDisplaySets()
    ),
    what
  );
  const sourceImageIds = referencedDisplaySet.imageIds;
  if (!sourceImageIds?.length) {
    throw new Error(`${what} references a display set that has no images`);
  }

  const arrayBuffer = await derivedDisplaySets.retrievePart10(
    getDisplaySetDataSource(displaySet, extensionManager),
    displaySet.instance,
    signal
  );
  report(0.6);
  const map = readParametricMap(arrayBuffer);
  derivedDisplaySets.requireCurrentDisplaySet(displaySetService, displaySet, signal);

  // The volume slices follow the source images along the scan axis. The sort
  // gets a copy: it reverses `wadouri` image ids in the array it is given,
  // which is the image list of the referenced display set.
  const sortedImageIds = csUtils.sortImageIdsAndGetSpacing([...sourceImageIds]).sortedImageIds;
  const built = buildParametricMapVolume(map, sortedImageIds.map(getSourceImage));
  report(0.9);

  const uncovered = built.covered.filter(covered => !covered).length;
  const warnings = [
    uncovered ? `${uncovered} of the referenced images have no value and read 0` : '',
    built.nonFiniteCount ? `${built.nonFiniteCount} values map to no finite number and read 0` : '',
  ].filter(Boolean);
  if (warnings.length) {
    const message = `${what}: ${warnings.join('; ')}.`;
    console.warn(LOG_PREFIX, message);
    uiNotificationService?.show({ title: 'Parametric map', message, type: 'warning' });
  }

  derivedDisplaySets.requireCurrentDisplaySet(displaySetService, displaySet, signal);
  const previous = loadedMaps.get(displaySetInstanceUID);
  const registered = displaySetRegistry.get(displaySetInstanceUID);
  if (
    (previous && previous.displaySet !== displaySet) ||
    (registered && registered !== displaySet)
  ) {
    throw new Error(`${what} is already registered by another owner.`);
  }
  releaseParametricMap.call(displaySet);
  const imageIds: string[] = [];
  try {
    // Real-world values are not integers: the window spans exactly their range.
    const voiLUTFunction = csEnums.VOILUTFunctionType.LINEAR_EXACT;
    const [min, max] = built.range;
    const { windowWidth, windowCenter } = csUtils.windowLevel.toWindowLevel(
      min,
      max,
      voiLUTFunction
    );
    const sliceLength = map.rows * map.columns;
    sortedImageIds.forEach((sourceImageId, index) => {
      const imageId = `${volumeId}:${index}`;
      const plane = metaData.get(csEnums.MetadataModules.IMAGE_PLANE, sourceImageId);
      // Listed first, so a failure below releases what was made of it.
      imageIds.push(imageId);
      setImageMetadata(imageId, {
        [csEnums.MetadataModules.GENERAL_SERIES]: {
          modality: 'PMAP',
          seriesInstanceUID: displaySet.SeriesInstanceUID,
        },
        [csEnums.MetadataModules.VOI_LUT]: {
          windowCenter: [windowCenter],
          windowWidth: [Math.max(windowWidth, Number.EPSILON)],
          voiLUTFunction,
        },
      });
      imageLoader.createAndCacheLocalImage(imageId, {
        scalarData: built.values.subarray(index * sliceLength, (index + 1) * sliceLength),
        dimensions: [plane.columns, plane.rows],
        spacing: [plane.columnPixelSpacing, plane.rowPixelSpacing],
        origin: plane.imagePositionPatient,
        direction: plane.imageOrientationPatient ?? [...plane.rowCosines, ...plane.columnCosines],
        frameOfReferenceUID: plane.frameOfReferenceUID,
        referencedImageId: sourceImageId,
      });
    });
    volumeLoader.createAndCacheVolumeFromImagesSync(volumeId, imageIds);
    derivedDisplaySets.requireCurrentDisplaySet(displaySetService, displaySet, signal);

    Object.assign(fields, {
      volumeId,
      units: built.units,
      realWorldValueMappings: built.mappings,
      valueRange: built.range,
    } satisfies ParametricMapFields);
    loadedMaps.set(displaySetInstanceUID, { displaySet, volumeId, imageIds });
  } catch (error) {
    removeFromCache(volumeId, imageIds);
    throw error;
  }
  report(1);
}

/** Release the volume and images. DisplaySetService owns the registry entry. */
export function releaseParametricMap(this: AppTypes.DisplaySet): void {
  const id = this.displaySetInstanceUID;
  const loaded = loadedMaps.get(id);
  if (loaded?.displaySet !== this) {
    return;
  }
  loadedMaps.delete(id);
  if (this.volumeId === loaded.volumeId) {
    delete this.volumeId;
  }
  removeFromCache(loaded.volumeId, loaded.imageIds);
}

function removeFromCache(volumeId: string, imageIds: string[]): void {
  try {
    if (cache.getVolumeLoadObject(volumeId) || cache.getVolume(volumeId)) {
      cache.removeVolumeLoadObject(volumeId);
    }
  } catch (error) {
    console.warn(LOG_PREFIX, `Could not release the volume ${volumeId}`, error);
  }
  for (const imageId of imageIds) {
    imageMetadata.delete(imageId);
    try {
      if (cache.getImageLoadObject(imageId) || cache.getImage(imageId)) {
        cache.removeImageLoadObject(imageId, { force: true });
      }
    } catch (error) {
      console.warn(LOG_PREFIX, `Could not release the image ${imageId}`, error);
    }
  }
}

/** The geometry and the identity of a source image, from its metadata. */
function getSourceImage(imageId: string): SourceImage {
  const plane = metaData.get(csEnums.MetadataModules.IMAGE_PLANE, imageId) ?? {};
  const general = metaData.get(csEnums.MetadataModules.GENERAL_IMAGE, imageId) ?? {};
  const orientation =
    plane.imageOrientationPatient ??
    (plane.rowCosines && plane.columnCosines
      ? [...plane.rowCosines, ...plane.columnCosines]
      : undefined);
  return {
    imageId,
    sopInstanceUID: general.sopInstanceUID ?? metaData.get('instance', imageId)?.SOPInstanceUID,
    frameNumber: getFrameNumber(imageId),
    position: plane.imagePositionPatient ? [...plane.imagePositionPatient] : undefined,
    orientation: orientation ? [...orientation] : undefined,
    rows: plane.rows,
    columns: plane.columns,
    frameOfReferenceUID: plane.frameOfReferenceUID,
  };
}

/** The frame of a multi-frame source image, as the SEG adapter reads it. */
function getFrameNumber(imageId: string): number | undefined {
  const fromImageId = csUtils.FrameRange.imageIdToFrameStart(imageId);
  if (Number.isFinite(fromImageId)) {
    return fromImageId;
  }
  const numberOfFrames = Number(metaData.get('instance', imageId)?.NumberOfFrames);
  if (numberOfFrames > 1) {
    const frameNumber = Number(
      metaData.get(csEnums.MetadataModules.FRAME_MODULE, imageId)?.frameNumber
    );
    return Number.isFinite(frameNumber) ? frameNumber : undefined;
  }
  return undefined;
}
