import {
  cache,
  imageLoader,
  imageLoadPoolManager,
  metaData,
  StreamingDynamicImageVolume,
  utilities,
} from '@cornerstonejs/core';

/**
 * A 4D volume of Cornerstone for the tests: the volume class, the voxel
 * manager and the cache of Cornerstone, as its dynamic volume loader makes
 * them, over images made in the test. Each dimension group has FRAMES frames
 * of COLUMNS x ROWS voxels, on a grid of 1 mm.
 */
export const COLUMNS = 3;
export const ROWS = 2;
export const FRAMES = 4;
export const FRAME_LENGTH = COLUMNS * ROWS;

/**
 * The value of a voxel of a dimension group: different for each group, frame
 * and voxel, and not a whole number, so that a sum shows the rounding of
 * single precision.
 */
export function voxelValue(dimensionGroupNumber: number, index: number): number {
  return dimensionGroupNumber * 100.125 + index * 0.37;
}

// The load options of a streaming volume ask whether the device renders float
// textures, which opens a WebGL context; jsdom has none, and says so on the
// console for each image unless the canvas answers that it has no context.
HTMLCanvasElement.prototype.getContext = (() => null) as never;

/** The plane of each image of the fixtures, which the metadata of a study gives before its pixels arrive. */
const planes = new Map<string, Record<string, unknown>>();
let planeProviderAdded = false;

function addPlaneProvider() {
  if (planeProviderAdded) {
    return;
  }
  planeProviderAdded = true;
  metaData.addProvider(
    (type: string, imageId: string) =>
      type === 'imagePlaneModule' ? planes.get(imageId) : undefined,
    10000
  );
}

function planeOf(frame: number) {
  return {
    frameOfReferenceUID: 'fixture-frame-of-reference',
    rows: ROWS,
    columns: COLUMNS,
    imagePositionPatient: [0, 0, frame],
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    rowCosines: [1, 0, 0],
    columnCosines: [0, 1, 0],
    pixelSpacing: [1, 1],
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    sliceThickness: 1,
  };
}

/**
 * Makes a 4D volume and puts it in the cache, loading, with no image yet.
 * The load is started and its requests are held back, so that
 * `deliverDimensionGroup` can deliver the images. An uneven series has no image
 * of the slices in `missing`, by dimension group: the list of the group then
 * has holes there, as Cornerstone's loader leaves them.
 */
export function createDynamicVolume({
  volumeId,
  numDimensionGroups,
  missing = {},
}: {
  volumeId: string;
  numDimensionGroups: number;
  missing?: Record<number, number[]>;
}): StreamingDynamicImageVolume {
  addPlaneProvider();
  const imageIdGroups = Array.from({ length: numDimensionGroups }, (_, group) => {
    const slices = new Array<string>(FRAMES);
    for (let frame = 0; frame < FRAMES; frame++) {
      if (!missing[group + 1]?.includes(frame)) {
        slices[frame] = `fixture4d:${volumeId}:${group + 1}:${frame}`;
      }
    }
    return slices;
  });
  imageIdGroups.forEach(imageIds =>
    imageIds.forEach((imageId, frame) => planes.set(imageId, planeOf(frame)))
  );
  const dimensions: [number, number, number] = [COLUMNS, ROWS, FRAMES];
  // `flat` leaves out the holes.
  const imageIds = imageIdGroups.flat();
  const voxelManager = utilities.VoxelManager.createScalarDynamicVolumeVoxelManager({
    dimensions,
    imageIdGroups,
    dimensionGroupNumber: 1,
    numberOfComponents: 1,
    dataType: 'Float32Array',
  });
  const volume = new StreamingDynamicImageVolume(
    {
      volumeId,
      metadata: { Modality: 'PT', FrameOfReferenceUID: 'fixture-frame-of-reference' } as never,
      dimensions,
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      imageIds,
      imageIdGroups,
      splittingTag: 'FrameReferenceTime',
      voxelManager,
      numberOfComponents: 1,
      dataType: 'Float32Array',
    } as never,
    {
      imageIds,
      loadStatus: { loaded: false, loading: false, cancelled: false, callbacks: [] },
    } as never
  );
  cache.putVolumeSync(volumeId, volume);
  // Also for a later `load`, which asks again for what no request covers.
  jest.spyOn(imageLoadPoolManager, 'addRequest').mockImplementation(() => undefined);
  volume.load();
  return volume;
}

/** Delivers the images of a dimension group to its volume, as a loader does. */
export function deliverDimensionGroup(
  volume: StreamingDynamicImageVolume,
  dimensionGroupNumber: number
): void {
  volume.getDimensionGroupSliceImageIds(dimensionGroupNumber).forEach((imageId, frame) => {
    const image = imageLoader.createAndCacheLocalImage(imageId, {
      scalarData: Float32Array.from({ length: FRAME_LENGTH }, (_, pixel) =>
        voxelValue(dimensionGroupNumber, frame * FRAME_LENGTH + pixel)
      ),
      dimensions: [COLUMNS, ROWS],
      spacing: [1, 1, 1],
      origin: [0, 0, frame],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'fixture-frame-of-reference',
    } as never);
    volume.successCallback(imageId, image);
  });
}

/** Removes a 4D volume, its images, and what was derived from it. */
export function removeVolume(volumeId: string): void {
  const volume = cache.getVolume(volumeId);
  volume?.imageIds.forEach(imageId => {
    if (cache.getImageLoadObject(imageId) || cache.getImage(imageId)) {
      cache.removeImageLoadObject(imageId, { force: true });
    }
  });
  if (cache.getVolumeLoadObject(volumeId) || volume) {
    cache.removeVolumeLoadObject(volumeId);
  }
}
