import { cache, displaySetRegistry } from '@cornerstonejs/core';
import DisplaySetService from '@ohif/core/src/services/DisplaySetService/DisplaySetService';

import {
  createDynamicVolume,
  deliverDimensionGroup,
  FRAME_LENGTH,
  FRAMES,
  removeVolume,
  voxelValue,
} from '../__tests__/dynamicVolumeFixture';
import {
  computeImageFromDimensionGroups,
  dimensionGroupsOf,
  getComputedDisplaySet,
  type ComputedDisplaySet,
  type ComputedImageOperation,
} from './computedImages';
import { getSegmentationDynamicDisplaySet } from './dynamicVolume';

const DYNAMIC_VOLUME_ID = 'cornerstoneStreamingDynamicImageVolume:pt4d';
/** The volume of another 4D series, which a test puts under the UID of the first. */
const OTHER_DYNAMIC_VOLUME_ID = 'cornerstoneStreamingDynamicImageVolume:other4d';
const LENGTH = FRAME_LENGTH * FRAMES;

const dynamicDisplaySet: AppTypes.DisplaySet = {
  displaySetInstanceUID: 'pt4d',
  StudyInstanceUID: 'study',
  SeriesNumber: 4,
  Modality: 'PT',
  FrameOfReferenceUID: 'fixture-frame-of-reference',
  volumeId: DYNAMIC_VOLUME_ID,
  isDynamicVolume: true,
  instances: [],
};

/** The display set services of a test, one for each viewer; each ends its session after the test. */
const services: DisplaySetService[] = [];

/**
 * OHIF's display set service, with the 4D series as a row of its catalog: the
 * catalog of a viewer, and the one that writes the registrations of its rows
 * in `displaySetRegistry`. Two of them over the same 4D series are two
 * viewers of one study.
 */
function createDisplaySetService(): DisplaySetService {
  const displaySetService = new DisplaySetService();
  displaySetService.addDisplaySets(dynamicDisplaySet);
  services.push(displaySetService);
  return displaySetService;
}

function compute(
  displaySetService: DisplaySetService,
  operation: ComputedImageOperation,
  dimensionGroupNumbers: number[]
): ComputedDisplaySet {
  return computeImageFromDimensionGroups({
    dynamicDisplaySet,
    operation,
    dimensionGroupNumbers,
    displaySetService,
  });
}

/** The rows of the catalog that are computed from the 4D series, as the panel finds them. */
function computedRows(displaySetService: DisplaySetService): AppTypes.DisplaySet[] {
  return displaySetService
    .getActiveDisplaySets()
    .filter(row => row.referencedDisplaySetInstanceUID === dynamicDisplaySet.displaySetInstanceUID);
}

/** The events of a display set service, by name, from now on. */
function recordEvents(displaySetService: DisplaySetService, ...names: string[]) {
  const events: Array<{ name: string; event: unknown }> = [];
  names.forEach(name => displaySetService.subscribe(name, event => events.push({ name, event })));
  return events;
}

/** Every event that tells the panes about the rows of a catalog. */
function recordRowEvents(displaySetService: DisplaySetService) {
  const { EVENTS } = displaySetService;
  return recordEvents(
    displaySetService,
    EVENTS.DISPLAY_SETS_ADDED,
    EVENTS.DISPLAY_SETS_CHANGED,
    EVENTS.DISPLAY_SETS_REMOVED,
    EVENTS.DISPLAY_SET_UPDATED
  );
}

/** The update that the catalog sends for a change of a row. */
function updated(
  displaySetService: DisplaySetService,
  displaySetInstanceUID: string,
  change: AppTypes.DisplaySetUpdate['change']
) {
  return {
    name: displaySetService.EVENTS.DISPLAY_SET_UPDATED,
    event: { displaySetInstanceUID, change },
  };
}

/** A 4D volume of 20 dimension groups, of which the groups given have loaded. */
function loadVolume(loaded: number[]) {
  const volume = createDynamicVolume({ volumeId: DYNAMIC_VOLUME_ID, numDimensionGroups: 20 });
  loaded.forEach(group => deliverDimensionGroup(volume, group));
  return volume;
}

/** The voxels of a volume of the cache. */
function voxelsOf(volumeId: string): number[] {
  const { voxelManager } = cache.getVolume(volumeId);
  return Array.from({ length: LENGTH }, (_, index) => voxelManager.getAtIndex(index) as number);
}

/** Whether the cache holds one of the images given. */
function holdsAnImage(imageIds: string[]): boolean {
  return imageIds.some(imageId => !!cache.getImage(imageId));
}

/** Whether the cache holds the volume of a computed image, or one of its images. */
function holdsAnyOf(displaySet: ComputedDisplaySet, imageIds = displaySet.imageIds): boolean {
  return !!cache.getVolumeLoadObject(displaySet.volumeId) || holdsAnImage(imageIds);
}

/** The voxels of an operation, in single precision and in the order of the groups, as Cornerstone computes. */
function expected(operation: 'SUM' | 'AVERAGE' | 'SUBTRACT', groups: number[]): number[] {
  const values = new Float32Array(LENGTH);
  for (let index = 0; index < LENGTH; index++) {
    if (operation === 'SUBTRACT') {
      values[index] =
        Math.fround(voxelValue(groups[0], index)) - Math.fround(voxelValue(groups[1], index));
      continue;
    }
    for (const group of groups) {
      values[index] += Math.fround(voxelValue(group, index));
    }
    if (operation === 'AVERAGE') {
      values[index] /= groups.length;
    }
  }
  return Array.from(values);
}

afterEach(() => {
  // As at mode exit: each display set service ends its session.
  services.splice(0).forEach(displaySetService => displaySetService.onModeExit());
  removeVolume(DYNAMIC_VOLUME_ID);
  removeVolume(OTHER_DYNAMIC_VOLUME_ID);
  jest.restoreAllMocks();
  // Nothing that a computation made stays in the cache.
  expect(cache.getVolumes()).toEqual([]);
  expect(cache.getCacheSize()).toBe(0);
});

describe('a computed image of a 4D series', () => {
  it('is added to the display set service with its values, and registered once so that a pane mounts it by its UID', async () => {
    loadVolume([1, 2, 3]);
    const displaySetService = createDisplaySetService();
    const add = jest.spyOn(displaySetRegistry, 'add');
    const whenAdded: unknown[] = [];
    displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SETS_ADDED,
      ({ displaySetsAdded: [row] }: { displaySetsAdded: ComputedDisplaySet[] }) =>
        whenAdded.push({
          computed: getComputedDisplaySet(displaySetService, 'pt4d'),
          isLoaded: row.isLoaded,
          description: row.SeriesDescription,
          voxels: voxelsOf(row.volumeId),
        })
    );
    const updates = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SET_UPDATED);

    const displaySet = compute(displaySetService, 'SUM', [1, 2, 3]);

    const { displaySetInstanceUID, volumeId } = displaySet;
    // The listeners of the new row find it whole: its values are written before it is added.
    expect(whenAdded).toEqual([
      {
        computed: displaySet,
        isLoaded: true,
        description: 'SUM 1-3',
        voxels: expected('SUM', [1, 2, 3]),
      },
    ]);
    expect(updates).toEqual([]);
    expect(displaySetService.getDisplaySetByUID(displaySetInstanceUID)).toBe(displaySet);
    expect(computedRows(displaySetService)).toEqual([displaySet]);
    expect(displaySetRegistry.get(displaySetInstanceUID)).toBe(displaySet);
    // The service wrote the registration, once; the extension writes none.
    expect(add.mock.calls.filter(([id]) => id === displaySetInstanceUID)).toHaveLength(1);
    expect(volumeId).toBe(`cornerstoneStreamingImageVolume:${displaySetInstanceUID}`);
    expect(displaySet).toMatchObject({
      imageIds: cache.getVolume(volumeId).imageIds,
      numImageFrames: FRAMES,
      referencedDisplaySetInstanceUID: 'pt4d',
      FrameOfReferenceUID: 'fixture-frame-of-reference',
      Modality: 'PT',
      SeriesDescription: 'SUM 1-3',
      isReconstructable: true,
      isDerived: true,
      madeInClient: true,
      excludeFromThumbnailBrowser: true,
    });
    expect(displaySet.isLoaded).toBe(true);
    expect(voxelsOf(volumeId)).toEqual(expected('SUM', [1, 2, 3]));
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(displaySet);
    // The service knows what it was made from; a pane that loads it mounts it as it is.
    await expect(displaySetService.resolveReferences(displaySetInstanceUID)).resolves.toEqual([
      'pt4d',
    ]);
    const { imageIds } = displaySet;
    await expect(displaySetService.load(displaySetInstanceUID)).resolves.toBe(displaySet);
    expect(displaySet.imageIds).toBe(imageIds);
    expect(updates).toEqual([]);
  });

  it('holds the values of the groups it reads while the 4D series shows a group that has not loaded', () => {
    const volume = loadVolume([1, 2, 5]);
    volume.dimensionGroupNumber = 7;
    const displaySetService = createDisplaySetService();

    for (const [operation, groups] of [
      ['SUM', [1, 2]],
      ['AVERAGE', [1, 2, 5]],
      ['SUBTRACT', [5, 1]],
    ] as const) {
      const displaySet = compute(displaySetService, operation, [...groups]);
      expect(voxelsOf(displaySet.volumeId)).toEqual(expected(operation, [...groups]));
    }
    expect(volume.dimensionGroupNumber).toBe(7);
    expect(computedRows(displaySetService)).toHaveLength(1);
  });

  it('computes into the same display set again, and tells the catalog that its pixels changed, also with the same description', () => {
    loadVolume([1, 2, 3, 4]);
    const displaySetService = createDisplaySetService();
    const addDisplaySets = jest.spyOn(displaySetService, 'addDisplaySets');
    const events = recordEvents(
      displaySetService,
      displaySetService.EVENTS.DISPLAY_SET_UPDATED,
      displaySetService.EVENTS.DISPLAY_SETS_REMOVED
    );

    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    const { imageIds } = displaySet;
    expect(compute(displaySetService, 'AVERAGE', [2, 3, 4])).toBe(displaySet);
    expect(compute(displaySetService, 'AVERAGE', [2, 3, 4])).toBe(displaySet);

    expect(addDisplaySets).toHaveBeenCalledTimes(1);
    expect(computedRows(displaySetService)).toEqual([displaySet]);
    expect(displaySetRegistry.get(displaySet.displaySetInstanceUID)).toBe(displaySet);
    expect(displaySet.SeriesDescription).toBe('AVERAGE 2-4');
    expect(voxelsOf(displaySet.volumeId)).toEqual(expected('AVERAGE', [2, 3, 4]));
    // The same volume and images: the panes draw the values written in place,
    // and the statistics of the segmentations drawn over it are measured again.
    expect(displaySet.imageIds).toBe(imageIds);
    const { displaySetInstanceUID } = displaySet;
    expect(events).toEqual([
      updated(displaySetService, displaySetInstanceUID, 'pixels'),
      updated(displaySetService, displaySetInstanceUID, 'pixels'),
    ]);
  });

  it('leaves with the session of its viewer: the service ends it, and its release frees the volume and the images', () => {
    loadVolume([1, 20]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUBTRACT', [1, 20]);
    const { displaySetInstanceUID } = displaySet;
    const events = recordRowEvents(displaySetService);
    expect(holdsAnyOf(displaySet)).toBe(true);

    displaySetService.onModeExit();

    // The panes of a session that ends hear of no removal.
    expect(events).toEqual([]);
    expect(displaySetService.getDisplaySetByUID(displaySetInstanceUID)).toBeUndefined();
    expect(displaySetRegistry.get(displaySetInstanceUID)).toBeUndefined();
    expect(holdsAnyOf(displaySet)).toBe(false);
    expect(displaySet.isLoaded).toBe(false);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBeUndefined();
  });

  it('is its own to its viewer: a computation, a load or a session end in another viewer leaves it', async () => {
    loadVolume([1, 2]);
    // Two viewers of one study: the 4D series has the same UID and volume in both.
    const viewer = createDisplaySetService();
    const other = createDisplaySetService();
    const mine = compute(viewer, 'SUM', [1, 2]);
    const theirs = compute(other, 'AVERAGE', [1, 2]);

    expect(theirs).not.toBe(mine);
    expect(theirs.displaySetInstanceUID).not.toBe(mine.displaySetInstanceUID);
    expect(theirs.volumeId).not.toBe(mine.volumeId);
    expect(getComputedDisplaySet(viewer, 'pt4d')).toBe(mine);
    expect(getComputedDisplaySet(other, 'pt4d')).toBe(theirs);
    expect(computedRows(viewer)).toEqual([mine]);
    expect(computedRows(other)).toEqual([theirs]);

    // The cache dropped both: each viewer makes its own again, from its own operation.
    cache.removeVolumeLoadObject(mine.volumeId);
    cache.removeVolumeLoadObject(theirs.volumeId);
    await viewer.load(mine.displaySetInstanceUID);
    expect(voxelsOf(mine.volumeId)).toEqual(expected('SUM', [1, 2]));
    expect(theirs.isLoaded).toBe(false);
    await other.load(theirs.displaySetInstanceUID);
    expect(voxelsOf(theirs.volumeId)).toEqual(expected('AVERAGE', [1, 2]));

    other.onModeExit();

    expect(holdsAnyOf(theirs)).toBe(false);
    expect(viewer.getDisplaySetByUID(mine.displaySetInstanceUID)).toBe(mine);
    expect(displaySetRegistry.get(mine.displaySetInstanceUID)).toBe(mine);
    expect(voxelsOf(mine.volumeId)).toEqual(expected('SUM', [1, 2]));
    // And it computes into the same display set again.
    expect(compute(viewer, 'AVERAGE', [1, 2])).toBe(mine);
    expect(voxelsOf(mine.volumeId)).toEqual(expected('AVERAGE', [1, 2]));
  });

  it('is made again in place when the cache dropped its volume: the same row and UID, which the panes mount again', () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const first = compute(displaySetService, 'SUM', [1, 2]);
    const { displaySetInstanceUID, volumeId } = first;
    const droppedImageIds = [...first.imageIds];
    // As a purge of the volume does: its images stay, no longer held by a volume.
    cache.removeVolumeLoadObject(volumeId);
    expect(first.isLoaded).toBe(false);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(first);
    const addDisplaySets = jest.spyOn(displaySetService, 'addDisplaySets');
    const events = recordRowEvents(displaySetService);

    expect(compute(displaySetService, 'AVERAGE', [1, 2])).toBe(first);

    expect(first.displaySetInstanceUID).toBe(displaySetInstanceUID);
    expect(first.volumeId).toBe(volumeId);
    expect(first.isLoaded).toBe(true);
    // A new volume under the same id, of new images; the dropped images leave the cache.
    expect(cache.getVolume(volumeId).imageIds).toEqual(first.imageIds);
    expect(first.imageIds).toHaveLength(FRAMES);
    expect(first.imageIds.some(imageId => droppedImageIds.includes(imageId))).toBe(false);
    expect(holdsAnImage(droppedImageIds)).toBe(false);
    expect(voxelsOf(volumeId)).toEqual(expected('AVERAGE', [1, 2]));
    // The row stays: no pane hears of a removal or of a new row. The catalog
    // registers the new images of the same row, and the panes mount it again.
    expect(addDisplaySets).not.toHaveBeenCalled();
    expect(events).toEqual([updated(displaySetService, displaySetInstanceUID, 'remount')]);
    expect(computedRows(displaySetService)).toEqual([first]);
    expect(displaySetRegistry.findIds(first.imageIds[0])).toEqual([displaySetInstanceUID]);
    expect(displaySetRegistry.get(displaySetInstanceUID)).toBe(first);
    expect(first.SeriesDescription).toBe('AVERAGE 1-2');

    // Once there, the volume is written in place again.
    expect(compute(displaySetService, 'SUM', [1, 2])).toBe(first);
    expect(events[1]).toEqual(updated(displaySetService, displaySetInstanceUID, 'pixels'));
    expect(voxelsOf(volumeId)).toEqual(expected('SUM', [1, 2]));
  });

  it('is made again in place when the cache dropped one of its images, or holds only a pending load of its volume', () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const first = compute(displaySetService, 'SUM', [1, 2]);
    const { volumeId } = first;

    const imagesBefore = [...first.imageIds];
    cache.removeImageLoadObject(imagesBefore[1], { force: true });
    expect(first.isLoaded).toBe(false);
    const events = recordRowEvents(displaySetService);
    expect(compute(displaySetService, 'SUM', [1, 2])).toBe(first);
    expect(holdsAnImage(imagesBefore)).toBe(false);
    expect(voxelsOf(volumeId)).toEqual(expected('SUM', [1, 2]));
    // The same description: the panes mount the new volume all the same.
    expect(events).toEqual([updated(displaySetService, first.displaySetInstanceUID, 'remount')]);
    expect(displaySetRegistry.findIds(first.imageIds[0])).toEqual([first.displaySetInstanceUID]);

    // A pane that mounted the row meanwhile started a load of the volume that
    // never ends: the computation takes its place.
    const imagesThen = [...first.imageIds];
    cache.removeVolumeLoadObject(volumeId);
    cache.putVolumeLoadObject(volumeId, { promise: new Promise(() => undefined) } as never);
    expect(cache.getVolume(volumeId)).toBeUndefined();
    expect(first.isLoaded).toBe(false);
    expect(compute(displaySetService, 'AVERAGE', [1, 2])).toBe(first);
    expect(events[1]).toEqual(updated(displaySetService, first.displaySetInstanceUID, 'remount'));
    expect(holdsAnImage(imagesThen)).toBe(false);
    expect(voxelsOf(volumeId)).toEqual(expected('AVERAGE', [1, 2]));
    expect(computedRows(displaySetService)).toEqual([first]);
  });

  it('is made again on the grid of its 4D volume when that grid changed, so that the values fit it', () => {
    const volume = loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    const imagesBefore = [...displaySet.imageIds];
    const events = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SET_UPDATED);

    // The 4D series moved: its volume has another origin now.
    volume.origin = [0, 0, 10];
    expect(compute(displaySetService, 'AVERAGE', [1, 2])).toBe(displaySet);

    expect(cache.getVolume(displaySet.volumeId).origin).toEqual([0, 0, 10]);
    expect(holdsAnImage(imagesBefore)).toBe(false);
    expect(voxelsOf(displaySet.volumeId)).toEqual(expected('AVERAGE', [1, 2]));
    expect(events).toEqual([
      updated(displaySetService, displaySet.displaySetInstanceUID, 'remount'),
    ]);
  });

  it('is made again when a pane loads it after the cache dropped its volume or an image of it: the same values, from its own operation and dimension groups', async () => {
    loadVolume([1, 2, 3, 4]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    // Its values are those of the last computation.
    const groups = [1, 2, 3];
    expect(compute(displaySetService, 'AVERAGE', groups)).toBe(displaySet);
    const { displaySetInstanceUID, volumeId } = displaySet;
    // The caller's array is not the computation's.
    groups.push(4);
    groups[0] = 2;
    const droppedImageIds = [...displaySet.imageIds];
    cache.removeVolumeLoadObject(volumeId);
    expect(displaySet.isLoaded).toBe(false);
    const events = recordRowEvents(displaySetService);

    await expect(displaySetService.load(displaySetInstanceUID)).resolves.toBe(displaySet);

    expect(displaySet.isLoaded).toBe(true);
    expect(voxelsOf(volumeId)).toEqual(expected('AVERAGE', [1, 2, 3]));
    expect(displaySet.SeriesDescription).toBe('AVERAGE 1-3');
    expect(cache.getVolume(volumeId).imageIds).toEqual(displaySet.imageIds);
    expect(holdsAnImage(droppedImageIds)).toBe(false);
    // A pane that still holds the dropped volume mounts the new one.
    expect(events).toEqual([updated(displaySetService, displaySetInstanceUID, 'remount')]);
    expect(displaySetRegistry.findIds(displaySet.imageIds[0])).toEqual([displaySetInstanceUID]);
    expect(displaySetRegistry.get(displaySetInstanceUID)).toBe(displaySet);

    // An image of it dropped.
    cache.removeImageLoadObject(displaySet.imageIds[2], { force: true });
    expect(displaySet.isLoaded).toBe(false);
    await displaySetService.load(displaySetInstanceUID);
    expect(displaySet.isLoaded).toBe(true);
    expect(voxelsOf(volumeId)).toEqual(expected('AVERAGE', [1, 2, 3]));
    expect(events).toHaveLength(2);

    // Several panes at once: one load, which makes it once.
    cache.removeVolumeLoadObject(volumeId);
    await Promise.all([
      displaySetService.load(displaySetInstanceUID),
      displaySetService.load(displaySetInstanceUID),
    ]);
    expect(events).toHaveLength(3);
    expect(voxelsOf(volumeId)).toEqual(expected('AVERAGE', [1, 2, 3]));
  });

  it('fails clearly, and makes nothing, when what its values are made of is not there', async () => {
    const volume = loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    const { displaySetInstanceUID, volumeId } = displaySet;
    cache.removeVolumeLoadObject(volumeId);
    const updates = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SET_UPDATED);
    const madeNothing = () => {
      expect(cache.getVolumeLoadObject(volumeId)).toBeUndefined();
      expect(displaySet.isLoaded).toBe(false);
      expect(updates).toEqual([]);
    };

    // The cache dropped an image of a dimension group that it reads: it would read as zeros.
    cache.removeImageLoadObject(volume.getDimensionGroupImageIds(2)[0], { force: true });
    await expect(displaySetService.load(displaySetInstanceUID)).rejects.toThrow(
      'The computed image SUM 1-2 cannot be made again: Dimension groups 2 have not loaded yet'
    );
    madeNothing();

    // The 4D volume left the cache.
    removeVolume(DYNAMIC_VOLUME_ID);
    await expect(displaySetService.load(displaySetInstanceUID)).rejects.toThrow(
      'The computed image SUM 1-2 cannot be made again: the 4D volume of pt4d is not loaded'
    );
    madeNothing();

    // The 4D series left the viewer.
    displaySetService.deleteDisplaySet('pt4d');
    await expect(displaySetService.load(displaySetInstanceUID)).rejects.toThrow(
      'The computed image SUM 1-2 cannot be made again: its 4D series pt4d is not in the viewer'
    );
    madeNothing();
    expect(displaySetService.getDisplaySetByUID(displaySetInstanceUID)).toBe(displaySet);
  });

  it('is the computed image of its 4D series again when its row comes back, and is made again when a pane loads it', async () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUBTRACT', [2, 1]);
    const { displaySetInstanceUID, volumeId } = displaySet;
    displaySetService.deleteDisplaySet(displaySetInstanceUID);
    expect(holdsAnyOf(displaySet)).toBe(false);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBeUndefined();

    // Another owner adds the row back: a mode that keeps its display sets, for one.
    displaySetService.addDisplaySets(displaySet);

    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(displaySet);
    expect(displaySet.isLoaded).toBe(false);
    await expect(displaySetService.load(displaySetInstanceUID)).resolves.toBe(displaySet);
    expect(voxelsOf(volumeId)).toEqual(expected('SUBTRACT', [2, 1]));
    expect(displaySetRegistry.get(displaySetInstanceUID)).toBe(displaySet);
    // The next computation writes into it.
    expect(compute(displaySetService, 'SUM', [1, 2])).toBe(displaySet);
    expect(computedRows(displaySetService)).toEqual([displaySet]);
    expect(voxelsOf(volumeId)).toEqual(expected('SUM', [1, 2]));

    // Back again, and computed before any pane loads it: made again too.
    displaySetService.deleteDisplaySet(displaySetInstanceUID);
    displaySetService.addDisplaySets(displaySet);
    const updates = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SET_UPDATED);
    expect(compute(displaySetService, 'AVERAGE', [1, 2])).toBe(displaySet);
    expect(updates).toEqual([updated(displaySetService, displaySetInstanceUID, 'remount')]);
    expect(voxelsOf(volumeId)).toEqual(expected('AVERAGE', [1, 2]));
  });

  it('is never made again, written or claimed through another 4D series put under the UID of its own, and its segmentations stay off that series', async () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const earlier = compute(displaySetService, 'SUM', [1, 2]);
    const { displaySetInstanceUID, volumeId } = earlier;
    const segmentationSeries = (sourceId: string) =>
      getSegmentationDynamicDisplaySet({ source: { displaySetId: sourceId } }, uid =>
        displaySetService.getDisplaySetByUID(uid)
      );
    expect(segmentationSeries(displaySetInstanceUID)).toBe(dynamicDisplaySet);
    // Another 4D series, of another volume, takes the UID 'pt4d'.
    const otherVolume = createDynamicVolume({
      volumeId: OTHER_DYNAMIC_VOLUME_ID,
      numDimensionGroups: 20,
    });
    [1, 2, 3].forEach(group => deliverDimensionGroup(otherVolume, group));
    const other: AppTypes.DisplaySet = {
      ...dynamicDisplaySet,
      SeriesInstanceUID: 'another-series',
      volumeId: OTHER_DYNAMIC_VOLUME_ID,
    };
    const updates = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SET_UPDATED);

    displaySetService.addDisplaySets(other);

    // The earlier computed image is of no 4D series in the catalog now.
    expect(earlier.referencedDisplaySetInstanceUID).toBeUndefined();
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBeUndefined();
    await expect(displaySetService.resolveReferences(displaySetInstanceUID)).resolves.toEqual([]);
    expect(segmentationSeries(displaySetInstanceUID)).toBeUndefined();
    // The replaced row computes nothing; the other series computes an image of its own.
    expect(() => compute(displaySetService, 'AVERAGE', [1, 2])).toThrow(
      'The 4D series pt4d is not in the viewer'
    );
    const theirs = computeImageFromDimensionGroups({
      dynamicDisplaySet: other,
      operation: 'AVERAGE',
      dimensionGroupNumbers: [1, 3],
      displaySetService,
    });
    expect(theirs).not.toBe(earlier);
    expect(theirs.displaySetInstanceUID).not.toBe(displaySetInstanceUID);
    expect(theirs.referencedDisplaySetInstanceUID).toBe('pt4d');
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(theirs);
    expect(segmentationSeries(theirs.displaySetInstanceUID)).toBe(other);
    expect(earlier.SeriesDescription).toBe('SUM 1-2');
    expect(voxelsOf(volumeId)).toEqual(expected('SUM', [1, 2]));
    expect(updates).toEqual([]);

    // Dropped from the cache, it is not made again from the other series.
    cache.removeVolumeLoadObject(volumeId);
    await expect(displaySetService.load(displaySetInstanceUID)).rejects.toThrow(
      'The computed image SUM 1-2 cannot be made again: its 4D series pt4d was replaced by another display set'
    );
    expect(cache.getVolumeLoadObject(volumeId)).toBeUndefined();
    expect(updates).toEqual([]);
  });

  it('keeps its 4D series when that very row leaves the catalog and comes back', async () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    const { displaySetInstanceUID, volumeId } = displaySet;

    displaySetService.deleteDisplaySet('pt4d');

    expect(displaySet.referencedDisplaySetInstanceUID).toBeUndefined();
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBeUndefined();
    expect(displaySet.isLoaded).toBe(true);

    displaySetService.addDisplaySets(dynamicDisplaySet);

    expect(displaySet.referencedDisplaySetInstanceUID).toBe('pt4d');
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(displaySet);
    cache.removeVolumeLoadObject(volumeId);
    await expect(displaySetService.load(displaySetInstanceUID)).resolves.toBe(displaySet);
    expect(voxelsOf(volumeId)).toEqual(expected('SUM', [1, 2]));
    expect(compute(displaySetService, 'AVERAGE', [1, 2])).toBe(displaySet);
    expect(voxelsOf(volumeId)).toEqual(expected('AVERAGE', [1, 2]));
  });

  it('frees its volume and its images as soon as another owner removes its row, and the next computation makes a new one', () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const first = compute(displaySetService, 'SUM', [1, 2]);

    displaySetService.deleteDisplaySet(first.displaySetInstanceUID);

    expect(holdsAnyOf(first)).toBe(false);
    expect(displaySetRegistry.get(first.displaySetInstanceUID)).toBeUndefined();
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBeUndefined();
    const events = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SETS_REMOVED);

    const second = compute(displaySetService, 'SUM', [1, 2]);

    expect(second).not.toBe(first);
    expect(second.displaySetInstanceUID).not.toBe(first.displaySetInstanceUID);
    expect(events).toEqual([]);
    expect(computedRows(displaySetService)).toEqual([second]);
    expect(displaySetRegistry.get(second.displaySetInstanceUID)).toBe(second);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(second);
    expect(voxelsOf(second.volumeId)).toEqual(expected('SUM', [1, 2]));
  });

  it('stays the computed image of its 4D series when another owner adds back an older one, which loads and leaves on its own', async () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const older = compute(displaySetService, 'SUM', [1, 2]);
    displaySetService.deleteDisplaySet(older.displaySetInstanceUID);
    const current = compute(displaySetService, 'AVERAGE', [1, 2]);

    displaySetService.addDisplaySets(older);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(current);
    // The latest one made stays the computed image, whatever the order of the rows.
    displaySetService.deleteDisplaySet(current.displaySetInstanceUID);
    displaySetService.addDisplaySets(current);
    expect(computedRows(displaySetService)).toEqual([older, current]);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(current);
    await displaySetService.load(current.displaySetInstanceUID);
    // A pane that mounts the older row makes it again, from its own operation.
    await displaySetService.load(older.displaySetInstanceUID);
    expect(voxelsOf(older.volumeId)).toEqual(expected('SUM', [1, 2]));
    // It leaves again: its release frees its own volume, not the current one.
    displaySetService.deleteDisplaySet(older.displaySetInstanceUID);

    expect(holdsAnyOf(older)).toBe(false);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(current);
    expect(computedRows(displaySetService)).toEqual([current]);
    expect(voxelsOf(current.volumeId)).toEqual(expected('AVERAGE', [1, 2]));
    expect(compute(displaySetService, 'SUM', [1, 2])).toBe(current);
  });

  it('frees its volume and its images as soon as another display set takes its UID, and leaves that display set', () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const first = compute(displaySetService, 'SUM', [1, 2]);
    const other: AppTypes.DisplaySet = {
      displaySetInstanceUID: first.displaySetInstanceUID,
      StudyInstanceUID: 'study',
      instances: [],
      isDerived: true,
      volumeId: 'otherVolumeLoader:other',
    };

    displaySetService.addDisplaySets(other);

    expect(holdsAnyOf(first)).toBe(false);
    expect(displaySetRegistry.get(first.displaySetInstanceUID)).toBe(other);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBeUndefined();

    const second = compute(displaySetService, 'AVERAGE', [1, 2]);

    expect(second.displaySetInstanceUID).not.toBe(first.displaySetInstanceUID);
    expect(displaySetService.getDisplaySetByUID(first.displaySetInstanceUID)).toBe(other);
    expect(displaySetRegistry.get(first.displaySetInstanceUID)).toBe(other);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(second);
    expect(voxelsOf(second.volumeId)).toEqual(expected('AVERAGE', [1, 2]));
  });

  it('is not taken for a copy of its row put under its UID: the copy is not loaded, its load refuses it, and nothing is made for it', async () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const original = compute(displaySetService, 'SUM', [1, 2]);
    const { displaySetInstanceUID, volumeId } = original;
    const copy = { ...original };
    expect(copy.isLoaded).toBeUndefined();

    displaySetService.addDisplaySets(copy);

    // The original row left: its release freed its volume and its images.
    expect(holdsAnyOf(original)).toBe(false);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBeUndefined();
    await expect(displaySetService.load(displaySetInstanceUID)).rejects.toThrow(
      `The display set ${displaySetInstanceUID} is not a computed image of this viewer`
    );
    expect(cache.getVolumeLoadObject(volumeId)).toBeUndefined();
    // The next computation makes a computed image of its own, which the copy's release leaves.
    const next = compute(displaySetService, 'AVERAGE', [1, 2]);
    expect(next.displaySetInstanceUID).not.toBe(displaySetInstanceUID);
    displaySetService.deleteDisplaySet(displaySetInstanceUID);
    expect(voxelsOf(next.volumeId)).toEqual(expected('AVERAGE', [1, 2]));
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBe(next);
  });

  it('makes nothing for a load that its row left before the load ran, or for a load of a row out of its catalog', async () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    const { displaySetInstanceUID, volumeId } = displaySet;
    cache.removeVolumeLoadObject(volumeId);

    const loading = displaySetService.load(displaySetInstanceUID);
    loading.catch(() => undefined);
    displaySetService.deleteDisplaySet(displaySetInstanceUID);

    await expect(loading).rejects.toThrow(
      `The display set "${displaySetInstanceUID}" was removed.`
    );
    // The load ran on after the abort, and stopped there.
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.getVolumeLoadObject(volumeId)).toBeUndefined();
    expect(holdsAnyOf(displaySet)).toBe(false);
    await expect(displaySet.load()).rejects.toThrow(
      `The computed image ${displaySetInstanceUID} is not in its viewer`
    );
    expect(cache.getVolumeLoadObject(volumeId)).toBeUndefined();

    // Back in its catalog, the next load makes it.
    displaySetService.addDisplaySets(displaySet);
    await expect(displaySetService.load(displaySetInstanceUID)).resolves.toBe(displaySet);
    expect(voxelsOf(volumeId)).toEqual(expected('SUM', [1, 2]));
  });

  it('makes nothing for a load that every pane that asked for gave up before it ran', async () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    const { displaySetInstanceUID, volumeId } = displaySet;
    cache.removeVolumeLoadObject(volumeId);
    const updates = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SET_UPDATED);
    const controller = new AbortController();

    const loading = displaySetService.load(displaySetInstanceUID, { signal: controller.signal });
    loading.catch(() => undefined);
    controller.abort();

    await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.getVolumeLoadObject(volumeId)).toBeUndefined();
    expect(displaySet.isLoaded).toBe(false);
    expect(updates).toEqual([]);
    // The next pane that asks gets it.
    await displaySetService.load(displaySetInstanceUID);
    expect(voxelsOf(volumeId)).toEqual(expected('SUM', [1, 2]));
  });

  it('is not the computed image of another viewer whose catalog holds its row, and the release there frees nothing', () => {
    loadVolume([1, 2]);
    const viewer = createDisplaySetService();
    const other = createDisplaySetService();
    const mine = compute(viewer, 'SUM', [1, 2]);

    other.addDisplaySets(mine);

    expect(getComputedDisplaySet(other, 'pt4d')).toBeUndefined();
    const theirs = compute(other, 'AVERAGE', [1, 2]);
    expect(theirs).not.toBe(mine);
    expect(voxelsOf(mine.volumeId)).toEqual(expected('SUM', [1, 2]));
    other.deleteDisplaySet(mine.displaySetInstanceUID);
    expect(mine.isLoaded).toBe(true);
    expect(voxelsOf(mine.volumeId)).toEqual(expected('SUM', [1, 2]));
    expect(getComputedDisplaySet(viewer, 'pt4d')).toBe(mine);
    expect(viewer.requireRegisteredDisplaySet(mine.displaySetInstanceUID)).toBe(mine);
  });

  it('makes nothing more for a load that a computation overtook', async () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    const { displaySetInstanceUID, volumeId } = displaySet;
    cache.removeVolumeLoadObject(volumeId);
    const updates = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SET_UPDATED);

    const loading = displaySetService.load(displaySetInstanceUID);
    expect(compute(displaySetService, 'AVERAGE', [1, 2])).toBe(displaySet);
    const { imageIds } = displaySet;

    await expect(loading).resolves.toBe(displaySet);
    expect(displaySet.imageIds).toBe(imageIds);
    expect(voxelsOf(volumeId)).toEqual(expected('AVERAGE', [1, 2]));
    expect(updates).toEqual([updated(displaySetService, displaySetInstanceUID, 'remount')]);
  });

  it('frees nothing on a release while its row is in its catalog, and nothing more on a second release', () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);

    displaySet.release();

    expect(displaySet.isLoaded).toBe(true);
    expect(voxelsOf(displaySet.volumeId)).toEqual(expected('SUM', [1, 2]));
    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);
    expect(holdsAnyOf(displaySet)).toBe(false);
    expect(() => displaySet.release()).not.toThrow();
    expect(holdsAnyOf(displaySet)).toBe(false);
  });

  it('stays one computed image when a listener of its new row computes again', () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const addDisplaySets = jest.spyOn(displaySetService, 'addDisplaySets');
    const add = jest.spyOn(displaySetRegistry, 'add');
    let fromListener: ComputedDisplaySet | undefined;
    displaySetService.subscribe(displaySetService.EVENTS.DISPLAY_SETS_ADDED, () => {
      fromListener ??= compute(displaySetService, 'AVERAGE', [1, 2]);
    });
    const updates = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SET_UPDATED);

    const displaySet = compute(displaySetService, 'SUM', [1, 2]);

    expect(displaySet).toBe(fromListener);
    expect(addDisplaySets).toHaveBeenCalledTimes(1);
    expect(computedRows(displaySetService)).toEqual([displaySet]);
    // Every registration of its UID is of this display set.
    const registrations = add.mock.calls.filter(([id]) => id === displaySet.displaySetInstanceUID);
    expect(registrations.length).toBeGreaterThan(0);
    expect(registrations.every(([, registered]) => registered === displaySet)).toBe(true);
    expect(displaySetRegistry.get(displaySet.displaySetInstanceUID)).toBe(displaySet);
    // The computation that wrote last wins: values and description agree.
    expect(displaySet.SeriesDescription).toBe('AVERAGE 1-2');
    expect(voxelsOf(displaySet.volumeId)).toEqual(expected('AVERAGE', [1, 2]));
    expect(updates).toEqual([
      updated(displaySetService, displaySet.displaySetInstanceUID, 'pixels'),
    ]);
  });

  it('keeps the description and the values of one computation when a listener of its update computes again', () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    let again = false;
    displaySetService.subscribe(displaySetService.EVENTS.DISPLAY_SET_UPDATED, () => {
      if (!again) {
        again = true;
        compute(displaySetService, 'AVERAGE', [1, 2]);
      }
    });

    expect(compute(displaySetService, 'SUBTRACT', [2, 1])).toBe(displaySet);

    expect(computedRows(displaySetService)).toEqual([displaySet]);
    expect(displaySet.SeriesDescription).toBe('AVERAGE 1-2');
    expect(voxelsOf(displaySet.volumeId)).toEqual(expected('AVERAGE', [1, 2]));
  });

  it('stays one computed image when a listener computes again while its volume is made anew', () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    cache.removeVolumeLoadObject(displaySet.volumeId);
    let again = false;
    let fromListener: ComputedDisplaySet | undefined;
    const updates = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SET_UPDATED);
    displaySetService.subscribe(displaySetService.EVENTS.DISPLAY_SET_UPDATED, () => {
      if (!again) {
        again = true;
        fromListener = compute(displaySetService, 'SUM', [1, 2]);
      }
    });

    expect(compute(displaySetService, 'AVERAGE', [1, 2])).toBe(displaySet);

    // The listener found the new volume, and wrote into it.
    expect(fromListener).toBe(displaySet);
    const { displaySetInstanceUID } = displaySet;
    expect(updates).toEqual([
      updated(displaySetService, displaySetInstanceUID, 'remount'),
      updated(displaySetService, displaySetInstanceUID, 'pixels'),
    ]);
    expect(computedRows(displaySetService)).toEqual([displaySet]);
    expect(cache.getVolume(displaySet.volumeId).imageIds).toEqual(displaySet.imageIds);
    expect(displaySet.SeriesDescription).toBe('SUM 1-2');
    expect(voxelsOf(displaySet.volumeId)).toEqual(expected('SUM', [1, 2]));
  });

  it('is not made when a listener of its new row removes it, and leaves nothing in the cache', () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const added: ComputedDisplaySet[] = [];
    const { unsubscribe } = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SETS_ADDED,
      ({ displaySetsAdded }: { displaySetsAdded: ComputedDisplaySet[] }) => {
        added.push(...displaySetsAdded);
        displaySetsAdded.forEach(row =>
          displaySetService.deleteDisplaySet(row.displaySetInstanceUID)
        );
      }
    );

    expect(() => compute(displaySetService, 'SUM', [1, 2])).toThrow(
      'The computed image was removed while it was made'
    );

    expect(added).toHaveLength(1);
    expect(holdsAnyOf(added[0])).toBe(false);
    expect(displaySetRegistry.get(added[0].displaySetInstanceUID)).toBeUndefined();
    expect(computedRows(displaySetService)).toEqual([]);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBeUndefined();
    unsubscribe();
    expect(voxelsOf(compute(displaySetService, 'SUM', [1, 2]).volumeId)).toEqual(
      expected('SUM', [1, 2])
    );
  });

  it('needs the dimension groups that it reads in the cache, and writes nothing otherwise', () => {
    const volume = loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    expect(() => compute(displaySetService, 'AVERAGE', [1, 2, 3, 4])).toThrow(
      'Dimension groups 3, 4 have not loaded yet'
    );
    expect(computedRows(displaySetService)).toEqual([]);
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBeUndefined();

    // A group that loaded, of which the cache dropped an image, reads as zeros there.
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    const updates = recordEvents(displaySetService, displaySetService.EVENTS.DISPLAY_SET_UPDATED);
    cache.removeImageLoadObject(volume.getDimensionGroupImageIds(2)[1], { force: true });
    expect(volume.isDimensionGroupLoaded(2)).toBe(false);
    expect(() => compute(displaySetService, 'AVERAGE', [1, 2])).toThrow(
      'Dimension groups 2 have not loaded yet'
    );
    expect(displaySet.SeriesDescription).toBe('SUM 1-2');
    expect(voxelsOf(displaySet.volumeId)).toEqual(expected('SUM', [1, 2]));
    expect(computedRows(displaySetService)).toEqual([displaySet]);
    expect(updates).toEqual([]);
  });

  it('computes nothing from a group without an image of a slice, which would count as zeros', () => {
    const volume = createDynamicVolume({
      volumeId: DYNAMIC_VOLUME_ID,
      numDimensionGroups: 3,
      missing: { 2: [1] },
    });
    [1, 2, 3].forEach(group => deliverDimensionGroup(volume, group));
    const displaySetService = createDisplaySetService();
    // The group is loaded: every image that it has is in.
    expect(volume.isDimensionGroupLoaded(2)).toBe(true);
    expect(() => compute(displaySetService, 'SUM', [1, 2, 3])).toThrow(
      'Dimension groups 2 have no image of some slices'
    );
    expect(computedRows(displaySetService)).toEqual([]);
    expect(voxelsOf(compute(displaySetService, 'SUBTRACT', [1, 3]).volumeId)).toEqual(
      expected('SUBTRACT', [1, 3])
    );
  });

  it('has the unit of the values that it holds now, also in the volume that it keeps', () => {
    const volume = loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const suv = { PT: { suvbw: 0.004 } };
    volume.scaling = suv as never;
    const displaySet = compute(displaySetService, 'SUM', [1, 2]);
    const computedVolume = cache.getVolume(displaySet.volumeId);
    expect(computedVolume.scaling).toEqual(suv);

    // The 4D series was reloaded without a factor. The computed volume stays, with new values.
    volume.scaling = undefined;
    compute(displaySetService, 'AVERAGE', [1, 2]);
    expect(cache.getVolume(displaySet.volumeId)).toBe(computedVolume);
    expect(computedVolume.scaling).toBeUndefined();
  });

  it('computes nothing from a PET whose images are on two scales', () => {
    const volume = loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    const [imageId] = volume.getDimensionGroupImageIds(1);
    cache.getImage(imageId).preScale = {
      scaled: true,
      scalingParameters: { modality: 'PT', suvbw: 0.004 } as never,
    } as never;
    expect(() => compute(displaySetService, 'SUM', [1, 2])).toThrow(
      'are in SUV and others are not'
    );
    expect(computedRows(displaySetService)).toEqual([]);
  });

  it('needs two dimension groups or more, and two different ones for a difference', () => {
    loadVolume([1, 2]);
    const displaySetService = createDisplaySetService();
    // Cornerstone's own check.
    expect(() => compute(displaySetService, 'SUM', [1])).toThrow('two or more dimension groups');
    expect(() => compute(displaySetService, 'SUBTRACT', [2, 2])).toThrow(
      'A difference needs two different dimension groups'
    );
    expect(getComputedDisplaySet(displaySetService, 'pt4d')).toBeUndefined();
    expect(computedRows(displaySetService)).toEqual([]);
  });

  it('reads every group of the range, or the two ends for a difference', () => {
    expect(dimensionGroupsOf('SUM', [3, 6])).toEqual([3, 4, 5, 6]);
    expect(dimensionGroupsOf('AVERAGE', [1, 2])).toEqual([1, 2]);
    expect(dimensionGroupsOf('SUBTRACT', [3, 6])).toEqual([3, 6]);
  });

  it('needs the 4D volume in the cache', () => {
    const displaySetService = createDisplaySetService();
    expect(() => compute(displaySetService, 'SUM', [1, 2])).toThrow(
      'The 4D volume of pt4d is not loaded yet'
    );
    expect(computedRows(displaySetService)).toEqual([]);
  });
});
