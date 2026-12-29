/**
 * The statistics handler with Cornerstone's own volumes, cache, segmentations, annotations and
 * statistics worker (run in this thread). Only OHIF's services are stand-ins. The requests of a
 * volume are held back, and each test delivers its images or lets them fail.
 */
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  eventTarget,
  getWebWorkerManager,
  imageLoader,
  imageLoadPoolManager,
  metaData,
  StreamingDynamicImageVolume,
  utilities as csUtils,
  volumeLoader,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  Enums as csToolsEnums,
  segmentation,
  SegmentBidirectionalTool,
  setReadOnly,
} from '@cornerstonejs/tools';
import '@cornerstonejs/tools/workers/computeWorker';

import {
  setupSegmentationModifiedHandler,
  setupSegmentStatisticsHandler,
} from './segmentationHandlers';
import { getVolumeLoadState } from './volumeLoadState';

// The copy of `comlink` that the worker itself imports. A Cornerstone that is linked into this
// tree brings its own, and a mock of the one that this file finds would not reach the worker.
jest.mock(
  require.resolve('comlink', {
    paths: [`${require.resolve('@cornerstonejs/tools/workers/computeWorker')}/..`],
  }),
  () => ({
    ...jest.requireActual('comlink'),
    expose: worker => {
      (globalThis as any).mockComputeWorker = worker;
    },
  })
);

const SLICES = 3;
const SIZE = 4;
const VOXEL = 5;

// The load options of a streaming volume ask for a WebGL context, which jsdom has not.
HTMLCanvasElement.prototype.getContext = (() => null) as never;

/** `real:<series>:<slice>:<group>`; the slices of one group lie 1 mm apart. */
const imageIdOf = (series: string, slice: number, group = 1) => `real:${series}:${slice}:${group}`;
const groupIds = (series: string, group = 1) =>
  Array.from({ length: SLICES }, (_, slice) => imageIdOf(series, slice, group));

const metadataProvider = (type: string, imageId: string) => {
  if (typeof imageId !== 'string' || !imageId.startsWith('real:')) {
    return undefined;
  }
  const [, series, slice, group] = imageId.split(':');
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: SIZE,
        columns: SIZE,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, Number(slice)],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        sliceThickness: 1,
        frameOfReferenceUID: 'FOR',
      };
    case 'imagePixelModule':
      return {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 0,
        photometricInterpretation: 'MONOCHROME2',
      };
    case 'generalSeriesModule':
      return { modality: 'MR', seriesInstanceUID: series };
    case 'TemporalPositionIdentifier':
      return series.startsWith('4d') ? Number(group) : undefined;
    default:
      return undefined;
  }
};

const valueOf = (slice: number, group: number) => 100 * group + slice;

function cacheImage(imageId: string): Types.IImage {
  const [, , slice, group] = imageId.split(':').map(Number);
  return imageLoader.createAndCacheLocalImage(imageId, {
    scalarData: new Float32Array(SIZE * SIZE).fill(valueOf(slice, group)),
    dimensions: [SIZE, SIZE],
    spacing: [1, 1],
    origin: [0, 0, slice],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    frameOfReferenceUID: 'FOR',
  } as never);
}

type Volume = Types.IImageVolume & {
  load(): void;
  cancelLoading(): void;
  successCallback(imageId: string, image: unknown): void;
  errorCallback(imageId: string, permanent: boolean, error: unknown): void;
};

/** Brings the images of a load that runs, as a loader does. */
const deliver = (volume: Volume, imageIds = volume.imageIds) =>
  imageIds.forEach(imageId =>
    volume.successCallback(imageId, cache.getImage(imageId) ?? cacheImage(imageId))
  );
const fail = (volume: Volume, imageIds = volume.imageIds) =>
  imageIds.forEach(imageId => volume.errorCallback(imageId, true, new Error('HTTP 500')));

volumeLoader.registerVolumeLoader('realVolume', cornerstoneStreamingImageVolumeLoader as never);

/** A 3D volume of a series, of which no load has started. */
const makeVolume = async (series: string) =>
  (await volumeLoader.createAndCacheVolume(`realVolume:${series}`, {
    imageIds: groupIds(series),
  })) as unknown as Volume;

/** A 4D volume of three groups, of which no load has started. */
function make4DVolume(series: string) {
  const imageIdGroups = [1, 2, 3].map(group => groupIds(series, group));
  const imageIds = imageIdGroups.flat();
  const grid = {
    dimensions: [SIZE, SIZE, SLICES],
    numberOfComponents: 1,
    dataType: 'Float32Array',
    imageIdGroups,
  };
  const volume = new StreamingDynamicImageVolume(
    {
      ...grid,
      volumeId: `real4D:${series}`,
      metadata: { Modality: 'MR', FrameOfReferenceUID: 'FOR' },
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      imageIds,
      splittingTag: 'TemporalPositionIdentifier',
      voxelManager: csUtils.VoxelManager.createScalarDynamicVolumeVoxelManager({
        ...grid,
        dimensionGroupNumber: 1,
      } as never),
    } as never,
    {
      imageIds,
      loadStatus: { loaded: false, loading: false, cancelled: false, callbacks: [] },
    } as never
  );
  cache.putVolumeSync(volume.volumeId, volume as never);
  return volume as unknown as Volume;
}

/** Adds a labelmap over images, with segments 1 and 2, and paints a voxel of segment 1 per slice given. */
function addMask(
  segmentationId: string,
  referencedImageIds: string[],
  painted: string[],
  volumeId?: string
) {
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(referencedImageIds);
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { label: 'one' }, 2: { label: 'two' } },
      source: { displaySetId: segmentationId, volumeId },
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds: frames.map(({ imageId }) => imageId), referencedImageIds },
      },
    } as never,
  ]);
  const paint = (imageIds: string[], label: number) =>
    frames.forEach(({ voxelManager }, i) => {
      if (imageIds.includes(referencedImageIds[i])) {
        voxelManager.setAtIndex(VOXEL, label);
      }
    });
  paint(painted, 1);
  return { erase: (imageIds = painted) => paint(imageIds, 0) };
}

/** A bidirectional measurement of a segment, as its tool stores it. */
function addBidirectional(
  annotationUID: string,
  segmentationId: string,
  segmentIndex: number,
  dimensionGroupNumber?: number
) {
  annotation.state.addAnnotation({
    annotationUID,
    metadata: {
      toolName: SegmentBidirectionalTool.toolName,
      FrameOfReferenceUID: 'FOR',
      segmentationId,
      segmentIndex,
      dimensionGroupNumber,
    },
    data: {
      handles: {
        points: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 1, 0],
          [1, 1, 0],
        ],
      },
      cachedStats: {},
    },
  } as never);
}
const isThere = (uid: string) => !!annotation.state.getAnnotation(uid);

/** Only the clock is a stand-in, so the wait takes no time. */
const settle = () => jest.advanceTimersByTimeAsync(20);

/** The handlers over the stores, for one segmentation whose source is `displaySet`. */
function start(
  segmentationId: string,
  displaySet: { volumeId?: string; imageIds: string[]; isDynamicVolume?: boolean },
  {
    group,
    compute,
    base,
  }: {
    group?: number;
    compute?: jest.Mock;
    /** The series that the pane shows, with `displaySet` as a layer over it. */
    base?: { displaySetId: string; dimensionGroupNumber?: number };
  } = {}
) {
  const pane = { group };
  const viewport =
    (group || base) &&
    ({
      id: 'pane',
      type: 'planarNext',
      getViewState: () => ({ dimensionGroupNumber: pane.group }),
      // Cornerstone answers for the source of the pane.
      getViewReference: () => ({
        FrameOfReferenceUID: 'FOR',
        ...(base ?? { displaySetId: segmentationId, dimensionGroupNumber: pane.group }),
      }),
      getCurrentImageId: () => undefined,
      getVolumeIds: () => [displaySet.volumeId],
    } as unknown as Types.IViewport);
  const { Events } = csToolsEnums;
  const EVENTS = {
    SEGMENTATION_DATA_MODIFIED: Events.SEGMENTATION_DATA_MODIFIED,
    SEGMENTATION_MODIFIED: Events.SEGMENTATION_MODIFIED,
    SEGMENTATION_REMOVED: Events.SEGMENTATION_REMOVED,
    SEGMENTATION_ADDED: Events.SEGMENTATION_ADDED,
  };
  const computeSegmentStatistics =
    compute ??
    jest.fn((id: string, index: number) =>
      segmentation
        .get(id)
        ?.segment(index)
        ?.computeStatistics(viewport ? { viewport } : undefined)
    );
  const services = {
    displaySetService: {
      EVENTS: { DISPLAY_SET_UPDATED: 'updated' },
      subscribe: () => ({ unsubscribe: () => undefined }),
      getDisplaySetByUID: () => ({ isReconstructable: true, ...displaySet }),
    },
    segmentationService: {
      EVENTS,
      subscribe: (event: string, callback: (detail: unknown) => void) => {
        const listener = ((evt: CustomEvent) => callback(evt.detail)) as EventListener;
        eventTarget.addEventListener(event, listener);
        return { unsubscribe: () => eventTarget.removeEventListener(event, listener) };
      },
      getSegmentations: () => segmentation.state.getSegmentations(),
      getSegmentation: (id: string) => segmentation.state.getSegmentation(id),
      getViewportIdsWithSegmentation: () => (viewport ? ['pane'] : []),
      computeSegmentStatistics,
      setSegmentCachedStats: (id: string, segmentIndex: number, cachedStats: never) =>
        segmentation.updateSegment({ segmentationId: id, segmentIndex }, { cachedStats }),
    },
    customizationService: {
      getCustomization: (key: string) =>
        key.endsWith('readableText') ? { mean: 'Mean', count: 'Count' } : undefined,
    },
    viewportGridService: { getActiveViewportId: () => 'pane' },
    cornerstoneViewportService: {
      EVENTS: { VIEWPORT_DATA_CHANGED: 'viewportDataChanged' },
      subscribe: () => ({ unsubscribe: () => undefined }),
      getCornerstoneViewport: () => viewport || undefined,
    },
  };
  const statistics = setupSegmentStatisticsHandler(
    services as never,
    { runCommand: jest.fn() } as never,
    { debounceTime: 0 }
  );
  const orphans = setupSegmentationModifiedHandler(services as never);
  running.push(statistics, orphans);
  return {
    pane,
    compute: computeSegmentStatistics as jest.Mock,
    /** Tells of an edit of segment 1, as a brush does, and lets the handler run. */
    edit: async () => {
      segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
        segmentationId,
        undefined,
        1
      );
      await settle();
    },
    stats: (segmentIndex = 1) =>
      segmentation.state.getSegmentation(segmentationId).segments[segmentIndex]
        .cachedStats as Record<string, any>,
  };
}

const running: Array<{ unsubscribe: () => void }> = [];
let warn: jest.SpyInstance;
const hasGivenUp = () => warn.mock.calls.some(([text]) => String(text).includes('not computed'));

beforeAll(() => {
  addTool(SegmentBidirectionalTool);
  metaData.addProvider(metadataProvider, 100000);
  jest.useFakeTimers();
});
afterAll(() => {
  jest.useRealTimers();
  metaData.removeProvider(metadataProvider);
});
beforeEach(() => {
  const manager = getWebWorkerManager();
  jest.spyOn(manager, 'registerWorker').mockImplementation(() => undefined);
  jest
    .spyOn(manager, 'executeTask')
    .mockImplementation(async (_worker, method, args) =>
      (globalThis as any).mockComputeWorker[method as string](args)
    );
  jest.spyOn(imageLoadPoolManager, 'addRequest').mockImplementation(() => undefined);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  running.splice(0).forEach(({ unsubscribe }) => unsubscribe());
  segmentation.removeAllSegmentations();
  annotation.state.removeAllAnnotations();
  csUtils.HistoryMemo.DefaultHistoryMemo.clear();
  cache.purgeCache();
  jest.restoreAllMocks();
});

let count = 0;

describe('what an edit does in each state of the load of its source', () => {
  type Scene = { volume: Volume; series: string };
  const cases: Array<[string, string, (scene: Scene) => void | Promise<unknown>]> = [
    ['never started', 'waits', () => undefined],
    [
      'never started, with an image that a stack loaded',
      'waits',
      ({ volume }) => void cacheImage(volume.imageIds[0]),
    ],
    ['loading', 'waits', ({ volume }) => volume.load()],
    [
      'loading, with some images in',
      'waits',
      ({ volume }) => {
        volume.load();
        deliver(volume, volume.imageIds.slice(1));
      },
    ],
    [
      'complete',
      'measured',
      ({ volume }) => {
        volume.load();
        deliver(volume);
      },
    ],
    [
      'one image failed',
      'given up',
      ({ volume }) => {
        volume.load();
        deliver(volume, volume.imageIds.slice(1));
        fail(volume, volume.imageIds.slice(0, 1));
      },
    ],
    [
      'every image failed',
      'given up',
      ({ volume }) => {
        volume.load();
        fail(volume);
      },
    ],
    [
      'every image failed, and a retry runs',
      'waits',
      ({ volume }) => {
        volume.load();
        fail(volume);
        volume.load();
      },
    ],
    [
      'every image failed, and a retry brought them',
      'measured',
      ({ volume }) => {
        volume.load();
        fail(volume);
        volume.load();
        deliver(volume);
      },
    ],
    [
      'every image failed, and the retry was cancelled',
      'waits',
      ({ volume }) => {
        volume.load();
        fail(volume);
        volume.load();
        volume.cancelLoading();
      },
    ],
    [
      'cancelled',
      'waits',
      ({ volume }) => {
        volume.load();
        volume.cancelLoading();
      },
    ],
    [
      'cancelled, with images that arrive late',
      'waits',
      ({ volume }) => {
        volume.load();
        volume.cancelLoading();
        deliver(volume);
      },
    ],
    [
      'failed, and replaced by a new volume under the same id',
      'waits',
      async ({ volume, series }) => {
        volume.load();
        fail(volume);
        cache.removeVolumeLoadObject(volume.volumeId);
        await makeVolume(series);
      },
    ],
  ];

  it.each(cases)('%s: it is %s', async (_state, wanted, prepare) => {
    const series = `load${++count}`;
    const compute = jest.fn(async () => ({ array: [], count: { name: 'count', value: 1 } }));
    addMask(series, groupIds(series), []);
    const { edit } = start(
      series,
      { volumeId: `realVolume:${series}`, imageIds: groupIds(series) },
      { compute }
    );
    await prepare({ volume: await makeVolume(series), series });
    await settle();
    compute.mockClear();
    warn.mockClear();

    await edit();
    expect(compute.mock.calls.length ? 'measured' : hasGivenUp() ? 'given up' : 'waits').toBe(
      wanted
    );
  });

  it('a job that waits ends when every image fails, and measures after a good retry', async () => {
    const series = `load${++count}`;
    addMask(series, groupIds(series), [imageIdOf(series, 1)]);
    const { edit, compute, stats } = start(series, {
      volumeId: `realVolume:${series}`,
      imageIds: groupIds(series),
    });
    const volume = await makeVolume(series);
    volume.load();
    await edit();
    expect(hasGivenUp()).toBe(false);

    fail(volume);
    await settle();
    expect(hasGivenUp()).toBe(true);
    expect(compute).not.toHaveBeenCalled();

    volume.load();
    deliver(volume);
    await settle();
    expect(stats().namedStats.mean.value).toBe(valueOf(1, 1));
  });

  it('a complete volume that lost an image is not complete any more, until a load brings it back', async () => {
    const series = `load${++count}`;
    const volume = await makeVolume(series);
    volume.load();
    deliver(volume);
    const lost = volume.imageIds[1];
    expect(getVolumeLoadState(volume)).toBe('complete');
    cache.removeImageLoadObject(lost, { force: true });
    // Cornerstone finds out with the next load: until then the volume says that it is loaded, and
    // records the image at full resolution, while its voxels read as zeros.
    expect(volume.loadStatus.loaded).toBe(true);
    expect(volume.getImageQuality(1)).toBeDefined();
    expect(volume.voxelManager.getAtIndex(SIZE * SIZE)).toBeFalsy();
    expect(getVolumeLoadState(volume)).toBe('incomplete');

    volume.load();
    expect(getVolumeLoadState(volume)).toBe('loading');
    deliver(volume, [lost]);
    expect(getVolumeLoadState(volume)).toBe('complete');
    expect(volume.voxelManager.getAtIndex(SIZE * SIZE)).toBe(valueOf(1, 1));
  });

  it('a group of a 4D volume that lost an image is not complete either, and the others are', () => {
    const series = `4dload${++count}`;
    const volume = make4DVolume(series);
    volume.load();
    deliver(volume);
    cache.removeImageLoadObject(imageIdOf(series, 1, 2), { force: true });
    expect([1, 2, 3].map(group => getVolumeLoadState(volume, group))).toEqual([
      'complete',
      'incomplete',
      'complete',
    ]);
    expect(getVolumeLoadState(volume)).toBe('incomplete');
  });

  it('a job that waits for a volume that leaves the cache is measured from the images', async () => {
    const series = `load${++count}`;
    const compute = jest.fn(async () => ({ array: [], count: { name: 'count', value: 1 } }));
    addMask(series, groupIds(series), []);
    const { edit } = start(
      series,
      { volumeId: `realVolume:${series}`, imageIds: groupIds(series) },
      { compute }
    );
    const volume = await makeVolume(series);
    volume.load();
    await edit();
    expect(compute).not.toHaveBeenCalled();
    cache.removeVolumeLoadObject(volume.volumeId);
    await settle();
    expect(compute).toHaveBeenCalled();
  });

  it('a 4D series is measured once the group on display is in, also when another one failed', async () => {
    const series = `4dload${++count}`;
    const volume = make4DVolume(series);
    addMask(series, volume.imageIds, [imageIdOf(series, 1, 1)], volume.volumeId);
    const { edit, stats, compute } = start(
      series,
      { volumeId: volume.volumeId, imageIds: volume.imageIds, isDynamicVolume: true },
      { group: 1 }
    );
    volume.load();
    await edit();
    expect(compute).not.toHaveBeenCalled();

    deliver(volume, groupIds(series, 1));
    await settle();
    expect(stats()).toMatchObject({
      dimensionGroupNumber: 1,
      namedStats: { mean: { value: valueOf(1, 1) }, count: { value: 1 } },
    });

    fail(volume, groupIds(series, 2));
    await edit();
    expect(stats().namedStats.mean.value).toBe(valueOf(1, 1));
    expect(hasGivenUp()).toBe(false);
  });

  describe('in a fusion pane, whose own view is that of the series below', () => {
    const CT = { displaySetId: 'ct' };

    /** One mask for every group of a 4D series, of which all groups are in but `failed`. */
    function fusionScene(own: boolean, failed?: number) {
      const series = `4dfusion${++count}`;
      const volume = make4DVolume(series);
      volume.load();
      deliver(
        volume,
        [1, 2, 3].filter(group => group !== failed).flatMap(group => groupIds(series, group))
      );
      if (failed) {
        fail(volume, groupIds(series, failed));
      }
      addMask(series, groupIds(series, 1), [imageIdOf(series, 1, 1)], volume.volumeId);
      const scene = start(
        series,
        { volumeId: volume.volumeId, imageIds: volume.imageIds, isDynamicVolume: true },
        { group: own ? 1 : undefined, base: CT }
      );
      const show = (group: number) => {
        if (own) {
          scene.pane.group = group;
        } else {
          (volume as unknown as Types.IDynamicImageVolume).dimensionGroupNumber = group;
        }
      };
      return { ...scene, show };
    }

    it.each([
      ['has a group of its own', true],
      ['follows the volume', false],
    ])('that %s, each edit is measured in the group on display', async (_, own) => {
      for (const failed of [undefined, 2]) {
        const { edit, stats, show } = fusionScene(own, failed);
        for (const group of [1, 3, 3, 1]) {
          show(group);
          await edit();
          expect(stats()).toMatchObject({
            dimensionGroupNumber: group,
            namedStats: { mean: { value: valueOf(1, group) }, count: { value: 1 } },
          });
        }
        expect(hasGivenUp()).toBe(false);

        show(2);
        await edit();
        expect(stats().namedStats?.mean.value).toBe(failed ? undefined : valueOf(1, 2));
        expect(hasGivenUp()).toBe(!!failed);
      }
    });

    it('a static series over a 4D one gets no group of it', async () => {
      const series = `fusion${++count}`;
      const volume = await makeVolume(series);
      volume.load();
      deliver(volume);
      addMask(series, volume.imageIds, [imageIdOf(series, 1)], volume.volumeId);
      const { edit, stats } = start(
        series,
        { volumeId: volume.volumeId, imageIds: volume.imageIds },
        { base: { displaySetId: 'pet4d', dimensionGroupNumber: 2 } }
      );
      await edit();
      expect(stats().namedStats.mean.value).toBe(valueOf(1, 1));
      expect(stats()).not.toHaveProperty('dimensionGroupNumber');
    });
  });
});

describe('the statistics of a segmentation that was just loaded', () => {
  /** Every segment has one voxel, in a slice of its own turn; the last one has none. */
  function loadedScene(segments: number) {
    const series = `loaded${++count}`;
    const imageIds = groupIds(series);
    imageIds.forEach(cacheImage);
    const indices = Array.from({ length: segments }, (_, i) => i + 1);
    const changes: number[] = [];
    let round = 0;
    let isOpen = false;
    const onModified = () => {
      if (!isOpen) {
        isOpen = true;
        round++;
        void Promise.resolve().then(() => (isOpen = false));
      }
      changes.push(round);
    };
    const load = async (hold?: (compute: () => Promise<unknown>) => Promise<unknown>) => {
      const compute = (id: string, index: number) =>
        segmentation.get(id)?.segment(index)?.computeStatistics();
      const scene = start(
        series,
        { imageIds },
        hold && { compute: jest.fn((id, index) => hold(async () => compute(id, index))) }
      );
      const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
      for (const index of indices.slice(0, -1)) {
        frames[index % SLICES].voxelManager.setAtIndex(index % (SIZE * SIZE), index);
      }
      segmentation.addSegmentations([
        {
          segmentationId: series,
          segments: Object.fromEntries(indices.map(index => [index, { label: `${index}` }])),
          source: { displaySetId: series },
          representation: {
            type: csToolsEnums.SegmentationRepresentations.Labelmap,
            data: {
              imageIds: frames.map(({ imageId }) => imageId),
              referencedImageIds: imageIds,
            },
          },
        } as never,
      ]);
      eventTarget.addEventListener(csToolsEnums.Events.SEGMENTATION_MODIFIED, onModified);
      try {
        await settle();
        await settle();
      } finally {
        eventTarget.removeEventListener(csToolsEnums.Events.SEGMENTATION_MODIFIED, onModified);
      }
      return scene;
    };
    return { series, indices, changes, load };
  }

  it('are those of each segment alone, and change it in one synchronous round', async () => {
    const { series, indices, changes, load } = loadedScene(13);
    const { stats, compute } = await load();
    expect(compute.mock.calls.map(call => call[1])).toEqual(indices);
    for (const index of indices) {
      const alone = await segmentation.get(series).segment(index).computeStatistics();
      expect(alone.count.value).toBe(index === 13 ? 0 : 1);
      if (index === 13) {
        expect(stats(index)).toEqual({});
        continue;
      }
      expect(stats(index).namedStats).toMatchObject({
        mean: { value: valueOf(index % SLICES, 1), unit: alone.mean.unit },
        count: { value: 1 },
      });
      expect(stats(index).namedStats.mean.value).toBe(alone.mean.value);
    }
    // Cornerstone draws each surface again for each change; the changes of one round share a frame.
    expect(changes).toEqual(Array(12).fill(1));
  });

  describe('and is edited before all is measured', () => {
    /** Loads 5 segments and holds the worker, so that `during` runs while the third is in it. */
    async function editDuring(during: (series: string) => unknown) {
      const { series, indices, load } = loadedScene(6);
      const release: Array<() => void> = [];
      const scene = await load(async compute => {
        const answer = await compute();
        await new Promise<void>(resolve => release.push(resolve));
        return answer;
      });
      const next = async () => {
        release.shift()?.();
        await settle();
      };
      await next();
      await next();
      expect(scene.compute).toHaveBeenCalledTimes(3);
      expect(await during(series)).toBe(true);
      for (let i = 0; i < 20 && release.length; i++) {
        await next();
      }
      /** Each segment is measured alone once more, and has to hold the same by now. */
      for (const index of indices) {
        const alone = await segmentation.get(series).segment(index)?.computeStatistics();
        const row = segmentation.state.getSegmentation(series).segments[index];
        const { namedStats } = (row?.cachedStats ?? {}) as Record<string, any>;
        expect(namedStats?.count.value).toBe(alone?.count.value || undefined);
        expect(namedStats?.mean.value).toBe(alone?.count.value ? alone.mean.value : undefined);
      }
      return scene.compute.mock.calls.map(call => call[1]);
    }
    /** Paints a voxel, as the brush stores a stroke. */
    const paint = (series: string, segmentIndex: number, slice: number, voxel: number) => {
      const data = new Uint8Array(SIZE * SIZE);
      data[voxel] = 1;
      return segmentation.modifySegment(segmentation.get(series).segment(segmentIndex), 'add', {
        grid: { imageIds: [groupIds(series)[slice]] },
        data,
      } as never);
    };

    it.each([
      ['that is measured', 1, [1, 2, 3, 4, 5, 6, 1]],
      ['that is in the worker', 3, [1, 2, 3, 4, 5, 6, 3]],
      ['still to come', 5, [1, 2, 3, 4, 6, 5]],
    ])('on free voxels of one %s, measure only that one again', async (_, index, measured) => {
      const calls = await editDuring(series => paint(series, index, 0, 12));
      expect([...calls].sort()).toEqual([...measured].sort());
    });

    it('with a stroke that takes the voxel of another one, are measured again in full', async () => {
      // Segment 2 has voxel 2 of slice 2. Cornerstone does not name two segments.
      const calls = await editDuring(series => paint(series, 1, 2, 2));
      expect(calls).toEqual([1, 2, 3, 1, 2, 3, 4, 5, 6]);
    });

    it('with the deletion of one, keep the others', async () => {
      const calls = await editDuring(series => segmentation.removeSegment(series, 1));
      expect(calls.filter(index => index !== 1)).toEqual([2, 3, 4, 5, 6]);
    });
  });

  it('go to the segments of a read-only one, without an undo step or an unlock', async () => {
    const { series, load } = loadedScene(3);
    const refused = jest.fn();
    eventTarget.addEventListener(csToolsEnums.Events.CHANGE_REFUSED, refused);
    try {
      const loading = load();
      setReadOnly({ segmentationId: series }, true);
      const { stats } = await loading;
      expect(stats(1).namedStats.count.value).toBe(1);
      expect(segmentation.get(series).isReadOnly).toBe(true);
      expect(csUtils.HistoryMemo.DefaultHistoryMemo.canUndo).toBe(false);
      expect(refused).not.toHaveBeenCalled();
    } finally {
      eventTarget.removeEventListener(csToolsEnums.Events.CHANGE_REFUSED, refused);
    }
  });
});

describe('the bidirectional measurements of a segment', () => {
  /** A mask over cached images of a static series. */
  function staticScene() {
    const series = `static${++count}`;
    const imageIds = groupIds(series);
    imageIds.forEach(cacheImage);
    const { erase } = addMask(series, imageIds, [imageIds[1]]);
    return { series, erase, ...start(series, { imageIds }) };
  }

  /** A mask over the images of some groups of a cached 4D series, in a pane that shows group 1. */
  function dynamicScene(maskedGroups: number[], paintedGroups: number[]) {
    const series = `4d${++count}`;
    const volume = make4DVolume(series);
    volume.load();
    deliver(volume);
    const { volumeId, imageIds } = volume;
    const { erase } = addMask(
      series,
      maskedGroups.flatMap(group => groupIds(series, group)),
      paintedGroups.map(group => imageIdOf(series, 1, group)),
      volumeId
    );
    addBidirectional('in-1', series, 1, 1);
    addBidirectional('in-2', series, 1, 2);
    return {
      series,
      erase,
      ...start(series, { volumeId, imageIds, isDynamicVolume: true }, { group: 1 }),
    };
  }

  it('go with its last voxel, and it has no statistics then', async () => {
    const { series, erase, edit, stats } = staticScene();
    addBidirectional('b', series, 1);
    await edit();
    expect(stats().namedStats).toMatchObject({ mean: { value: valueOf(1, 1) } });
    expect(isThere('b')).toBe(true);

    erase();
    await edit();
    // Not the NaN and the -Infinity of a mean and a maximum of nothing.
    expect(stats()).not.toHaveProperty('namedStats');
    expect(isThere('b')).toBe(false);
  });

  it('stay in the group where the segment still has voxels', async () => {
    const { series, erase, edit } = dynamicScene([1, 2, 3], [1, 2]);
    erase([imageIdOf(series, 1, 1)]);
    await edit();
    expect([isThere('in-1'), isThere('in-2')]).toEqual([false, true]);
  });

  it('go in every group when one mask serves them all, which is measured in the group on display', async () => {
    const { erase, edit, stats } = dynamicScene([2], [2]);
    await edit();
    expect(stats()).toMatchObject({
      dimensionGroupNumber: 1,
      namedStats: { mean: { value: valueOf(1, 1) } },
    });
    erase();
    await edit();
    expect([isThere('in-1'), isThere('in-2')]).toEqual([false, false]);
  });

  it('stay when the mask has no images in the group on display', async () => {
    const { edit, stats } = dynamicScene([2, 3], [2]);
    await edit();
    expect([isThere('in-1'), isThere('in-2')]).toEqual([true, true]);
    expect(stats()).not.toHaveProperty('namedStats');
  });

  it('that are locked stay without a warning to the user, and go with the lock', async () => {
    const { series, erase, edit } = staticScene();
    addBidirectional('b', series, 1);
    annotation.get('b').lock();
    const refused = jest.fn();
    eventTarget.addEventListener(csToolsEnums.Events.CHANGE_REFUSED, refused);
    try {
      erase();
      await edit();
      expect(isThere('b')).toBe(true);
      annotation.get('b').unlock();
      await settle();
      expect(isThere('b')).toBe(false);
      expect(refused).not.toHaveBeenCalled();
    } finally {
      eventTarget.removeEventListener(csToolsEnums.Events.CHANGE_REFUSED, refused);
    }
  });

  it('go with a deleted segment, and come back with an undo', async () => {
    const { series } = staticScene();
    addBidirectional('b', series, 1);
    expect(segmentation.removeSegment(series, 1)).toBe(true);
    await settle();
    expect(isThere('b')).toBe(false);
    csUtils.HistoryMemo.DefaultHistoryMemo.undo();
    await settle();
    expect(isThere('b')).toBe(true);
  });

  it('that name no segment of their mask are removed', async () => {
    const { series, edit } = staticScene();
    addBidirectional('orphan', series, 7);
    segmentation.updateSegment({ segmentationId: series, segmentIndex: 2 }, { label: 'renamed' });
    await edit();
    expect(isThere('orphan')).toBe(false);
  });
});
