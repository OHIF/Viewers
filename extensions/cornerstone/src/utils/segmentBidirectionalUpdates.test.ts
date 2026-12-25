/**
 * What an edit does to the largest bidirectional of each segment: the statistics handler with the
 * real command, and Cornerstone's own volumes, segmentations, annotations, access rules and worker
 * (run in this thread). Only the viewports and OHIF's services are stand-ins.
 */
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  displaySetRegistry,
  Enums,
  eventTarget,
  getWebWorkerManager,
  imageLoader,
  imageLoadPoolManager,
  metaData,
  StreamingDynamicImageVolume,
  triggerEvent,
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
} from '@cornerstonejs/tools';
import '@cornerstonejs/tools/workers/computeWorker';

import segmentationCommands from '../commands/segmentation';
import { awaitsDrawing, isBidirectionalOutdated } from './outdatedBidirectionals';
import {
  setupSegmentBidirectionalHandler,
  setupSegmentStatisticsHandler,
} from './segmentationHandlers';

jest.mock('@ohif/ui-next', () => ({ DiscardChanges: () => null }));
jest.mock('@ohif/i18n', () => ({ t: (key: string) => key }));
jest.mock('@ohif/extension-default', () => ({}));
jest.mock('@cornerstonejs/labelmap-interpolation', () => ({ interpolate: jest.fn() }));
jest.mock('../utils/promptDimensionGroupScope', () => ({ promptDimensionGroupScope: jest.fn() }));
// The copy of `comlink` that the worker itself imports: see segmentStatisticsRealData.test.ts.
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

const SLICES = 6;
const SIZE = 10;

// The load options of a streaming volume ask for a WebGL context, which jsdom has not.
HTMLCanvasElement.prototype.getContext = (() => null) as never;

/** `real:<series>:<slice>:<group>`; the slices of one group lie 1 mm apart. */
const groupIds = (series: string, group = 1) =>
  Array.from({ length: SLICES }, (_, slice) => `real:${series}:${slice}:${group}`);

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

function cacheImage(imageId: string): Types.IImage {
  const [, , slice, group] = imageId.split(':').map(Number);
  return imageLoader.createAndCacheLocalImage(imageId, {
    scalarData: new Float32Array(SIZE * SIZE).fill(100 * group + slice),
    dimensions: [SIZE, SIZE],
    spacing: [1, 1],
    origin: [0, 0, slice],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    frameOfReferenceUID: 'FOR',
  } as never);
}

type Volume = Types.IImageVolume & {
  load(): void;
  successCallback(imageId: string, image: unknown): void;
  errorCallback(imageId: string, permanent: boolean, error: unknown): void;
};

volumeLoader.registerVolumeLoader('realVolume', cornerstoneStreamingImageVolumeLoader as never);

/** Loads a volume, of which the images of some slices fail. */
function load(volume: Volume, failed: number[] = []) {
  volume.load();
  for (const imageId of volume.imageIds) {
    if (failed.includes(Number(imageId.split(':')[2]))) {
      volume.errorCallback(imageId, true, new Error('HTTP 500'));
    } else {
      volume.successCallback(imageId, cache.getImage(imageId) ?? cacheImage(imageId));
    }
  }
}

const makeVolume = async (series: string) =>
  (await volumeLoader.createAndCacheVolume(`realVolume:${series}`, {
    imageIds: groupIds(series),
  })) as unknown as Volume;

/** A 4D volume of three groups. */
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
  return volume as unknown as Volume & Types.IDynamicImageVolume;
}

/** The voxels of a block: from column `x` and row `y`, `width` by `height`. */
const block = (x: number, y: number, width: number, height: number) =>
  Array.from({ length: width * height }, (_, i) => {
    const row = y + Math.floor(i / width);
    return row * SIZE + x + (i % width);
  });

/** Only the clock is a stand-in, so the wait takes no time. */
const settle = () => jest.advanceTimersByTimeAsync(20);

type DisplaySet = { volumeId: string; imageIds: string[]; isDynamicVolume?: boolean };
type Pane = {
  /** The dimension group that it is pinned to. Without one it follows the volume. */
  group?: number;
  /** Whether it shows the mask. */
  shows: boolean;
  viewport: Types.IViewport;
};

const DATA_CHANGED = 'viewportDataChanged';
const running: Array<{ unsubscribe: () => void }> = [];
let count = 0;

/** A labelmap over the images of `source`, the viewports that show it, and the handlers of a mode. */
function open(
  source: string,
  displaySets: Record<string, DisplaySet>,
  { hold, isOff = false }: { hold?: () => unknown; isOff?: boolean } = {}
) {
  const id = `mask${++count}`;
  const { imageIds, volumeId } = displaySets[source];
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  segmentation.addSegmentations([
    {
      segmentationId: id,
      segments: { 1: { label: 'one' }, 2: { label: 'two' }, 3: { label: 'three' } },
      source: { displaySetId: source, volumeId },
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds: frames.map(({ imageId }) => imageId), referencedImageIds: imageIds },
      },
    } as never,
  ]);
  for (const [displaySetId, displaySet] of Object.entries(displaySets)) {
    displaySetRegistry.add(displaySetId, displaySet as never);
  }

  const panes = new Map<string, Pane>();
  /** Mounts a viewport, or mounts it again: another object takes its id. */
  const mount = (
    viewportId: string,
    displaySetId: string,
    { group, shows = true }: { group?: number; shows?: boolean } = {}
  ) => {
    unmount(viewportId);
    const volume = cache.getVolume(displaySets[displaySetId].volumeId) as Types.IDynamicImageVolume;
    const shown = () =>
      volume.isDynamicVolume() ? (pane.group ?? volume.dimensionGroupNumber) : undefined;
    const pane: Pane = {
      group,
      shows,
      viewport: {
        id: viewportId,
        renderingEngineId: 'engine',
        type: 'planarNext',
        isDestroyed: false,
        element: document.createElement('div'),
        isInAcquisitionPlane: () => true,
        getFrameOfReferenceUID: () => 'FOR',
        getViewState: () => ({ dimensionGroupNumber: pane.group }),
        getViewReference: () => ({
          FrameOfReferenceUID: 'FOR',
          displaySetId,
          volumeId: volume.volumeId,
          dimensionGroupNumber: shown(),
          referencedImageId: groupIds(displaySetId, shown())[0],
        }),
        getDisplaySets: () => [{ displaySetId, options: {} }],
        getVolumeIds: () => [volume.volumeId],
        getCurrentImageId: () => groupIds(displaySetId, shown())[0],
        getCamera: () => ({ viewPlaneNormal: [0, 0, -1], viewUp: [0, -1, 0] }),
      } as unknown as Types.IViewport,
    };
    panes.set(viewportId, pane);
    tell(DATA_CHANGED, { viewportId });
    return pane;
  };
  const unmount = (viewportId: string) => {
    const pane = panes.get(viewportId);
    if (pane) {
      (pane.viewport as { isDestroyed: boolean }).isDestroyed = true;
      panes.delete(viewportId);
    }
  };

  const listeners = new Map<string, Set<(detail: unknown) => void>>();
  const tell = (event: string, detail: unknown) =>
    listeners.get(event)?.forEach(callback => callback(detail));
  const compute = jest.fn(async (segmentationId: string, index: number, viewportId?: string) => {
    const viewport = panes.get(viewportId)?.viewport;
    const stats = await segmentation
      .get(segmentationId)
      ?.segment(index)
      ?.computeStatistics(viewport ? { viewport } : undefined);
    await hold?.();
    return stats;
  });
  const { Events } = csToolsEnums;
  const services = {
    uiNotificationService: { show: jest.fn() },
    displaySetService: {
      EVENTS: { DISPLAY_SET_UPDATED: 'updated' },
      subscribe: () => ({ unsubscribe: () => undefined }),
      getDisplaySetByUID: (displaySetId: string) =>
        displaySets[displaySetId] && {
          displaySetInstanceUID: displaySetId,
          isReconstructable: true,
          ...displaySets[displaySetId],
        },
    },
    segmentationService: {
      EVENTS: {
        SEGMENTATION_DATA_MODIFIED: Events.SEGMENTATION_DATA_MODIFIED,
        SEGMENTATION_MODIFIED: Events.SEGMENTATION_MODIFIED,
        SEGMENTATION_REMOVED: Events.SEGMENTATION_REMOVED,
        SEGMENTATION_ADDED: Events.SEGMENTATION_ADDED,
      },
      subscribe: (event: string, callback: (detail: unknown) => void) => {
        const listener = ((evt: CustomEvent) => callback(evt.detail)) as EventListener;
        eventTarget.addEventListener(event, listener);
        return { unsubscribe: () => eventTarget.removeEventListener(event, listener) };
      },
      getSegmentations: () => segmentation.state.getSegmentations(),
      getSegmentation: (segmentationId: string) =>
        segmentation.state.getSegmentation(segmentationId),
      getImport: () => undefined,
      getViewportIdsWithSegmentation: () =>
        [...panes].filter(([, { shows }]) => shows).map(([viewportId]) => viewportId),
      computeSegmentStatistics: compute,
      setSegmentCachedStats: (segmentationId: string, segmentIndex: number, cachedStats: never) =>
        segmentation.updateSegment({ segmentationId, segmentIndex }, { cachedStats }),
    },
    customizationService: {
      getCustomization: (key: string) =>
        key.endsWith('readableText')
          ? { mean: 'Mean', count: 'Count' }
          : key.endsWith('disableUpdateSegmentationStats') && isOff,
    },
    viewportGridService: { getActiveViewportId: () => panes.keys().next().value },
    cornerstoneViewportService: {
      EVENTS: { VIEWPORT_DATA_CHANGED: DATA_CHANGED },
      subscribe: (event: string, callback: (detail: unknown) => void) => {
        listeners.set(event, (listeners.get(event) ?? new Set()).add(callback));
        return { unsubscribe: () => listeners.get(event).delete(callback) };
      },
      getViewportIds: () => [...panes.keys()],
      getCornerstoneViewport: (viewportId: string) => panes.get(viewportId)?.viewport,
    },
  };
  // Cornerstone looks an id up among the viewports of its engines, which jsdom cannot make.
  const { hydrate } = SegmentBidirectionalTool;
  jest
    .spyOn(SegmentBidirectionalTool, 'hydrate')
    .mockImplementation((pane, ...rest) =>
      hydrate((panes.get(pane as string)?.viewport ?? pane) as never, ...rest)
    );
  const { actions } = segmentationCommands({
    servicesManager: { services },
    commandsManager: { run: jest.fn() },
  } as never);
  running.push(
    setupSegmentStatisticsHandler(
      services as never,
      { runCommand: (name: string, target: never) => actions[name](target) } as never,
      { debounceTime: 0 }
    ),
    setupSegmentBidirectionalHandler(services as never)
  );

  /** Writes voxels of a slice, as the brush stores a stroke: one undo step. */
  const paint = async (segmentIndex: number, slice: number, voxels: number[]) => {
    const data = new Uint8Array(SIZE * SIZE);
    voxels.forEach(voxel => (data[voxel] = 1));
    expect(
      await segmentation.modifySegment(segmentation.get(id).segment(segmentIndex), 'add', {
        grid: { imageIds: [imageIds[slice]] },
        data,
      } as never)
    ).toBe(true);
  };
  const lineOf = (segmentIndex: number, group?: number) =>
    annotation.state
      .getAllAnnotations()
      .find(
        ({ metadata }) =>
          metadata.segmentationId === id &&
          metadata.segmentIndex === segmentIndex &&
          metadata.dimensionGroupNumber === group
      );
  return {
    id,
    panes,
    mount,
    unmount,
    paint,
    compute,
    /** Measures a segment in a viewport, as the reader asks for it. */
    measure: async (segmentIndex: number, viewportId = 'a') => {
      await actions.runSegmentBidirectional({ segmentationId: id, segmentIndex, viewportId });
      await settle();
    },
    lineOf,
    /** The reader drags the handles of a line. */
    correct: (segmentIndex: number, group?: number) => {
      const line = lineOf(segmentIndex, group);
      line.data.handles.points = line.data.handles.points.map(([x, y, z]) => [x + 0.25, y, z]);
      triggerEvent(eventTarget, csToolsEnums.Events.ANNOTATION_MODIFIED, {
        annotation: line,
        changeType: csToolsEnums.ChangeTypes.HandlesUpdated,
      });
      return line.data.handles.points.map(point => [...point]);
    },
    /** 'outdated' until it has the axes of its segment. They have no size until a pane draws them. */
    stateOf: (segmentIndex: number, group?: number) => {
      const line = lineOf(segmentIndex, group);
      return isBidirectionalOutdated(line.annotationUID) && !awaitsDrawing(line)
        ? 'outdated'
        : 'right';
    },
    lengthOf: (segmentIndex: number, group?: number) => {
      const [from, to] = lineOf(segmentIndex, group).data.handles.points;
      return Math.hypot(...from.map((value, axis) => to[axis] - value));
    },
  };
}

let warn: jest.SpyInstance;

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

/** A block of 4 columns. Cornerstone finds perpendicular axes in one of 4 rows, and of 6. */
const rows = (from: number, to: number) => block(1, from, 4, to - from + 1);

/** A CT with three measured segments: 1 and 2 share the columns of a slice, 3 is on another one. */
async function openCT({
  failed,
  ...options
}: { failed?: number[]; hold?: () => unknown; isOff?: boolean } = {}) {
  const series = `ct${++count}`;
  const other = `ct${++count}`;
  const volume = await makeVolume(series);
  load(volume, failed);
  load(await makeVolume(other));
  const displaySets = Object.fromEntries(
    [series, other].map(name => [
      name,
      { volumeId: `realVolume:${name}`, imageIds: groupIds(name) },
    ])
  );
  const viewer = open(series, displaySets, options);
  viewer.mount('a', series);
  await viewer.paint(1, 1, rows(0, 5));
  await viewer.paint(2, 1, rows(6, 9));
  await viewer.paint(3, 3, rows(2, 5));
  await settle();
  for (const segmentIndex of [1, 2, 3]) {
    await viewer.measure(segmentIndex);
    expect(viewer.lineOf(segmentIndex)).toBeDefined();
  }
  return { ...viewer, series, other, volume };
}

describe('a stroke of segment 2 over a part of segment 1', () => {
  const stroke = rows(4, 9);

  it.each([
    ['', false],
    [' and locked', true],
  ])('leaves the line of segment 3 that the reader corrected%s', async (_, locked) => {
    const { paint, correct, lineOf, stateOf, lengthOf } = await openCT();
    const corrected = correct(3);
    if (locked) {
      annotation.get(lineOf(3).annotationUID).lock();
    }
    const before = [1, 2].map(index => lengthOf(index));
    const states = () => [1, 2, 3].map(index => stateOf(index));

    await paint(2, 1, stroke);
    await settle();
    expect(lineOf(3).data.handles.points).toEqual(corrected);
    expect(states()).toEqual(['right', 'right', 'right']);
    // The two that changed have new axes.
    expect(lengthOf(1)).toBeLessThan(before[0]);
    expect(lengthOf(2)).toBeGreaterThan(before[1]);

    csUtils.HistoryMemo.DefaultHistoryMemo.undo();
    await settle();
    expect(lineOf(3).data.handles.points).toEqual(corrected);
    expect(states()).toEqual(['right', 'right', 'right']);
    expect([1, 2].map(index => lengthOf(index))).toEqual(before);
  });

  it('measures the line of segment 3 again when that one changed too', async () => {
    const { paint, correct, lineOf, stateOf, lengthOf } = await openCT();
    const corrected = correct(3);
    const before = lengthOf(3);
    // Both at once: the second one names no segment, and the first is not measured yet.
    await paint(3, 3, rows(6, 7));
    await paint(2, 1, stroke);
    await settle();
    expect(lineOf(3).data.handles.points).not.toEqual(corrected);
    expect(lengthOf(3)).toBeGreaterThan(before);
    // The next one takes a part of it.
    await paint(2, 3, rows(6, 7));
    await settle();
    expect(lengthOf(3)).toBe(before);
    expect([1, 2, 3].map(index => stateOf(index))).toEqual(['right', 'right', 'right']);
  });

  it.each([
    ['an image is missing', { failed: [5] }],
    ['the statistics are turned off', { isOff: true }],
  ])('never replaces that line where %s, and measures the others', async (_, options) => {
    const { paint, correct, lineOf, stateOf, lengthOf } = await openCT(options);
    const corrected = correct(3);
    const before = lengthOf(2);
    await paint(2, 1, stroke);
    await settle();
    expect(lineOf(3).data.handles.points).toEqual(corrected);
    expect([1, 2].map(index => stateOf(index))).toEqual(['right', 'right']);
    expect(lengthOf(2)).toBeGreaterThan(before);
  });
});

it('a stroke over two segments leaves the third one of its group, where each group has a shape', async () => {
  const pet = `4dpet${++count}`;
  const dynamic = make4DVolume(pet);
  load(dynamic);
  const { mount, paint, measure, correct, lineOf, stateOf, lengthOf } = open(pet, {
    [pet]: { volumeId: dynamic.volumeId, imageIds: dynamic.imageIds, isDynamicVolume: true },
  });
  mount('a', pet, { group: 1 });
  // The first images of the mask are those of group 1.
  await paint(1, 1, rows(0, 5));
  await paint(2, 1, rows(6, 9));
  await paint(3, 3, rows(2, 5));
  await settle();
  for (const segmentIndex of [1, 2, 3]) {
    await measure(segmentIndex);
  }
  const corrected = correct(3, 1);
  const before = lengthOf(1, 1);
  await paint(2, 1, rows(4, 9));
  await settle();
  expect(lineOf(3, 1).data.handles.points).toEqual(corrected);
  expect([1, 2, 3].map(index => stateOf(index, 1))).toEqual(['right', 'right', 'right']);
  expect(lengthOf(1, 1)).toBeLessThan(before);
});

describe('an edit of a measured segment', () => {
  /** From 4 rows to 6. */
  const stroke = rows(4, 7);

  it('is measured again when an image of the series is missing, without statistics', async () => {
    const { id, paint, stateOf, lengthOf, compute } = await openCT({ failed: [5] });
    const before = lengthOf(3);
    await paint(3, 3, stroke);
    expect(stateOf(3)).toBe('outdated');
    await settle();
    expect(stateOf(3)).toBe('right');
    expect(lengthOf(3)).toBeGreaterThan(before);
    expect(compute).not.toHaveBeenCalled();
    expect(segmentation.state.getSegmentation(id).segments[3].cachedStats).not.toHaveProperty(
      'namedStats'
    );
  });

  it('is measured again where the statistics are turned off, without them', async () => {
    const { paint, stateOf, compute } = await openCT({ isOff: true });
    await paint(3, 3, stroke);
    expect(stateOf(3)).toBe('outdated');
    await settle();
    expect(stateOf(3)).toBe('right');
    expect(compute).not.toHaveBeenCalled();
  });

  it('is measured again when its statistics fail', async () => {
    const { paint, stateOf, compute } = await openCT();
    compute.mockRejectedValueOnce(new Error('worker failed'));
    await paint(3, 3, stroke);
    await settle();
    expect(stateOf(3)).toBe('right');
  });

  it('is measured on another series once a viewport shows that one', async () => {
    const { paint, measure, mount, unmount, series, other, ...viewer } = await openCT();
    const lineOnOther = () =>
      annotation.state
        .getAllAnnotations()
        .find(({ metadata }) => metadata.displaySetId === other && metadata.segmentIndex === 3);
    const isOutdated = () => {
      const line = lineOnOther();
      return isBidirectionalOutdated(line.annotationUID) && !awaitsDrawing(line);
    };
    annotation.state.removeAnnotation(viewer.lineOf(3).annotationUID);
    mount('a', other);
    await measure(3);
    expect(lineOnOther()).toBeDefined();
    unmount('a');
    mount('b', series);
    await paint(3, 3, stroke);
    await settle();
    expect(isOutdated()).toBe(true);
    mount('c', other);
    await settle();
    expect(isOutdated()).toBe(false);
  });

  describe('while its statistics run', () => {
    /** Edits segment 3, and lets `change` happen before the worker answers. */
    async function during(change: (viewer: Awaited<ReturnType<typeof openCT>>) => void) {
      let gate: Promise<void> | undefined;
      const viewer = await openCT({ hold: () => gate });
      viewer.mount('b', viewer.series);
      let release: () => void;
      gate = new Promise(resolve => (release = resolve));
      viewer.compute.mockClear();
      await viewer.paint(3, 3, stroke);
      await settle();
      expect(viewer.compute.mock.calls).toEqual([[viewer.id, 3, 'a']]);
      change(viewer);
      gate = undefined;
      release();
      await settle();
      return viewer;
    }

    it.each<[string, (viewer: Awaited<ReturnType<typeof openCT>>) => void]>([
      ['its viewport closes', ({ unmount }) => unmount('a')],
      [
        'its viewport gets another series',
        ({ mount, other }) => mount('a', other, { shows: false }),
      ],
      ['its viewport is mounted again', ({ mount, series }) => mount('a', series)],
    ])('is measured when %s', async (_, change) => {
      const { stateOf } = await during(change);
      expect(stateOf(3)).toBe('right');
    });

    it('is measured later when no viewport shows it for now', async () => {
      const { stateOf, mount, series } = await during(({ unmount }) => {
        unmount('a');
        unmount('b');
      });
      expect(stateOf(3)).toBe('outdated');
      mount('c', series);
      await settle();
      expect(stateOf(3)).toBe('right');
    });
  });
});

describe('the lines of a CT mask in a viewport that shows only a 4D series', () => {
  it.each([
    ['follows the volume', true],
    ['has a group of its own', false],
  ])('that %s are each measured again once their group shows', async (_, followsVolume) => {
    const [ct, pet] = [`ct${++count}`, `4dpet${++count}`];
    const volume = await makeVolume(ct);
    load(volume);
    const dynamic = make4DVolume(pet);
    load(dynamic);
    const { mount, paint, measure, stateOf, lengthOf } = open(ct, {
      [ct]: { volumeId: volume.volumeId, imageIds: volume.imageIds },
      [pet]: { volumeId: dynamic.volumeId, imageIds: dynamic.imageIds, isDynamicVolume: true },
    });
    const pane = mount('a', pet, { group: followsVolume ? undefined : 1 });
    const show = async (group: number) => {
      if (followsVolume) {
        dynamic.dimensionGroupNumber = group;
      } else {
        pane.group = group;
      }
      triggerEvent(eventTarget, Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED, {
        viewportId: 'a',
        volumeId: dynamic.volumeId,
        dimensionGroupNumber: group,
        followsVolume,
      });
      await settle();
    };
    await paint(1, 1, rows(1, 4));
    await settle();
    await measure(1);
    await show(3);
    await measure(1);
    const before = lengthOf(1, 1);
    expect(lengthOf(1, 3)).toBe(before);

    await paint(1, 1, rows(1, 6));
    expect([1, 3].map(group => stateOf(1, group))).toEqual(['outdated', 'outdated']);
    await settle();
    expect(stateOf(1, 3)).toBe('right');
    await show(1);
    expect(stateOf(1, 1)).toBe('right');
    expect([1, 3].every(group => lengthOf(1, group) > before)).toBe(true);
  });
});
