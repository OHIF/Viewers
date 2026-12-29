/**
 * The bidirectional commands with Cornerstone's own volumes, cache, segmentations, annotations,
 * access rules, `hydrate` and search (its worker runs in this thread). Only the viewports and
 * OHIF's services are stand-ins: a viewport says what it shows and in which plane, as a real one.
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
  utilities as csUtils,
  volumeLoader,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  context,
  Enums as csToolsEnums,
  segmentation,
  SegmentBidirectionalTool,
  utilities as cstUtils,
} from '@cornerstonejs/tools';
import '@cornerstonejs/tools/workers/computeWorker';

import segmentationCommands from './segmentation';
import { getOutdatedBidirectionals, markOutdated } from '../utils/outdatedBidirectionals';
import { setupSegmentStatisticsHandler } from '../utils/segmentationHandlers';

// The copy of `comlink` that the worker itself imports: a linked Cornerstone brings its own.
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
jest.mock('@ohif/ui-next', () => ({ DiscardChanges: () => null }));
jest.mock('@ohif/i18n', () => ({ t: (key: string) => key }));
jest.mock('@ohif/extension-default', () => ({}));
jest.mock('@cornerstonejs/labelmap-interpolation', () => ({ interpolate: jest.fn() }));
jest.mock('../utils/promptDimensionGroupScope', () => ({ promptDimensionGroupScope: jest.fn() }));

// The load options of a streaming volume ask for a WebGL context, which jsdom has not.
HTMLCanvasElement.prototype.getContext = (() => null) as never;

type Point = Types.Point3;
type Series = {
  row: Point;
  column: Point;
  /** From the origin of one slice to that of the next. */
  step: Point;
  slices: number;
};

const SIZE = 32;
const AXIAL = { row: [1, 0, 0] as Point, column: [0, 1, 0] as Point };
const SAGITTAL = { row: [0, 1, 0] as Point, column: [0, 0, -1] as Point };
const cross = ([a, b, c]: Point, [d, e, f]: Point): Point => [
  b * f - c * e,
  c * d - a * f,
  a * e - b * d,
];
const dot = (a: Point, b: Point) => a.reduce((sum, value, axis) => sum + value * b[axis], 0);

const allSeries: Record<string, Series> = {};
const imageIdOf = (series: string, slice: number) => `line:${series}:${slice}`;

const metadataProvider = (type: string, imageId: string) => {
  const [scheme, name, slice] = typeof imageId === 'string' ? imageId.split(':') : [];
  const series = scheme === 'line' ? allSeries[name] : undefined;
  if (!series) {
    return undefined;
  }
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: SIZE,
        columns: SIZE,
        rowCosines: series.row,
        columnCosines: series.column,
        imageOrientationPatient: [...series.row, ...series.column],
        imagePositionPatient: series.step.map(value => value * Number(slice)),
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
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
      return { modality: 'CT', seriesInstanceUID: name };
    default:
      return undefined;
  }
};

volumeLoader.registerVolumeLoader('lineVolume', cornerstoneStreamingImageVolumeLoader as never);

/** A series with its volume in the cache, as when a viewport has shown it. */
async function addSeries(name: string, series: Series) {
  allSeries[name] = series;
  const imageIds = Array.from({ length: series.slices }, (_, slice) => imageIdOf(name, slice));
  imageIds.forEach((imageId, slice) =>
    imageLoader.createAndCacheLocalImage(imageId, {
      scalarData: new Float32Array(SIZE * SIZE),
      dimensions: [SIZE, SIZE],
      spacing: [1, 1],
      origin: series.step.map(value => value * slice),
      direction: [...series.row, ...series.column, ...cross(series.row, series.column)],
      frameOfReferenceUID: 'FOR',
    } as never)
  );
  const volume = await volumeLoader.createAndCacheVolume(`lineVolume:${name}`, { imageIds });
  displaySetRegistry.add(name, { imageIds: volume.imageIds, volumeId: volume.volumeId } as never);
}

const target = { segmentationId: 'mask', segmentIndex: 1 };
let frames: Types.IImage[];

/** A labelmap over the images of a series, with segment 1. */
function addMask(series: string) {
  const referencedImageIds = displaySetRegistry.get(series).imageIds;
  frames = imageLoader.createAndCacheDerivedLabelmapImages(referencedImageIds) as Types.IImage[];
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 1: { label: 'one' }, 2: { label: 'two' } },
      source: { displaySetId: series, volumeId: `lineVolume:${series}` },
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds: frames.map(({ imageId }) => imageId), referencedImageIds },
      },
    } as never,
  ]);
}

/** Makes segment 1 a block of columns by rows on one image, as strokes and an eraser would. */
function paint(imageId: string, columns: number, rows: number) {
  frames.forEach(({ voxelManager, referencedImageId }) => {
    voxelManager.getScalarData().fill(0);
    for (let i = 0; i < columns * rows; i++) {
      if (referencedImageId === imageId) {
        voxelManager.setAtIndex(10 + (i % columns) + (20 + Math.floor(i / columns)) * SIZE, 1);
      }
    }
  });
  segmentation.triggerSegmentationEvents.triggerSegmentationDataModified('mask', undefined, 1);
  // As the statistics handler does for each edit.
  markOutdated(lines());
}

const lines = () => annotation.state.getAllAnnotations();
const lineOn = (series: string) => lines().find(({ metadata }) => metadata.displaySetId === series);
const pointsOf = (series: string) => lineOn(series)?.data.handles.points as Point[] | undefined;
/** The length and the width of the axes of a line. */
const sizeOf = (series: string) => {
  const points = pointsOf(series);
  return (
    points &&
    [0, 2].map(i =>
      Number(Math.hypot(...points[i].map((v, axis) => v - points[i + 1][axis])).toFixed(2))
    )
  );
};
/** The series whose line does not have the axes of the segment. */
const outdated = () => getOutdatedBidirectionals().map(({ metadata }) => metadata.displaySetId);

type Plane = { row: Point; column: Point };
type Pane = ReturnType<typeof createPane>;
/** A viewport that shows a series, with layers over it, in a plane. */
function createPane(id: string, [base, ...layers]: string[], { row, column }: Plane) {
  const viewPlaneNormal = cross(row, column).map(value => -value) as Point;
  const viewUp = column.map(value => -value) as Point;
  const { imageIds, volumeId } = displaySetRegistry.get(base);
  const own = allSeries[base];
  return {
    id,
    renderingEngineId: 'engine',
    type: Enums.ViewportType.PLANAR,
    isDestroyed: false,
    element: document.createElement('div'),
    isInAcquisitionPlane: () => Math.abs(dot(cross(own.row, own.column), viewPlaneNormal)) > 0.9999,
    getFrameOfReferenceUID: () => 'FOR',
    getImageIds: () => imageIds,
    getCurrentImageId: () => undefined,
    getCurrentImageIdIndex: () => 0,
    getVolumeIds: () => [volumeId],
    getRenderingEngine: () => undefined,
    getDisplaySets: () => [base, ...layers].map(displaySetId => ({ displaySetId, options: {} })),
    getViewReference: ({ points }: { points?: Point[] } = {}) => ({
      FrameOfReferenceUID: 'FOR',
      displaySetId: base,
      cameraFocalPoint: [0, 0, 0],
      viewPlaneNormal,
      viewUp,
      planeRestriction: {
        FrameOfReferenceUID: 'FOR',
        point: points?.[0] ?? [0, 0, 0],
        inPlaneVector1: viewUp,
        inPlaneVector2: row,
      },
    }),
  };
}

let panes: Record<string, Pane>;
const showPanes = (...shown: Pane[]) => {
  panes = Object.fromEntries(shown.map(pane => [pane.id, pane]));
};

const show = jest.fn();
const run = jest.fn();
const { actions } = segmentationCommands({
  servicesManager: {
    services: {
      uiNotificationService: { show },
      viewportGridService: { getActiveViewportId: () => Object.keys(panes)[0] },
      segmentationService: {
        getSegmentation: segmentation.state.getSegmentation,
        getImport: () => undefined,
      },
      displaySetService: {
        getDisplaySetByUID: (id: string) => ({
          displaySetInstanceUID: id,
          ...(displaySetRegistry.get(id) as object),
        }),
      },
      cornerstoneViewportService: {
        getViewportIds: () => Object.keys(panes),
        getCornerstoneViewport: (id: string) => panes[id],
      },
    },
  },
  commandsManager: { run },
} as never);

const compute = (viewportId: string) => actions.runSegmentBidirectional({ ...target, viewportId });
const update = (viewportId: string) =>
  actions.updateSegmentBidirectional({ ...target, viewportId });
const told = () => show.mock.calls.map(([{ id }]) => id);
let search: jest.SpyInstance;

beforeAll(() => {
  addTool(SegmentBidirectionalTool);
  metaData.addProvider(metadataProvider, 100000);
});
afterAll(() => metaData.removeProvider(metadataProvider));
beforeEach(() => {
  jest.clearAllMocks();
  const manager = getWebWorkerManager();
  jest.spyOn(manager, 'registerWorker').mockImplementation(() => undefined);
  search = jest
    .spyOn(manager, 'executeTask')
    .mockImplementation(async (_worker, method, args) =>
      (globalThis as any).mockComputeWorker[method as string](args)
    );
  jest.spyOn(imageLoadPoolManager, 'addRequest').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'time').mockImplementation(() => undefined);
  jest.spyOn(console, 'timeEnd').mockImplementation(() => undefined);
  // Cornerstone finds a viewport by its ID among those of its engines, which these are not in.
  const { hydrate } = SegmentBidirectionalTool;
  jest
    .spyOn(SegmentBidirectionalTool, 'hydrate')
    .mockImplementation((id, axes, options) =>
      hydrate(panes[id as string] as never, axes, options)
    );
});
afterEach(() => {
  segmentation.removeAllSegmentations();
  annotation.state.removeAllAnnotations();
  csUtils.HistoryMemo.DefaultHistoryMemo.clear();
  Object.keys(allSeries).forEach(name => {
    displaySetRegistry.remove(name);
    delete allSeries[name];
  });
  cache.purgeCache();
  jest.restoreAllMocks();
});

describe('a mask on the PET, with viewports of the PET and the CT', () => {
  beforeEach(async () => {
    await addSeries('ct', { ...AXIAL, step: [0, 0, 1], slices: 8 });
    await addSeries('pet', { ...AXIAL, step: [0, 0, 1], slices: 8 });
    addMask('pet');
    paint(imageIdOf('pet', 2), 3, 2);
  });

  const petPane = () => createPane('pet', ['pet'], AXIAL);
  const fusionPane = () => createPane('fusion', ['ct', 'pet'], AXIAL);
  const ctPane = () => createPane('ct', ['ct'], AXIAL);

  it.each([
    ['the fusion viewport alone', 'fusion', () => [fusionPane()]],
    ['a CT viewport beside one of the PET', 'ct', () => [ctPane(), petPane()]],
  ])('an edit in %s gives the line on the PET the new axes', async (_, active, layout) => {
    showPanes(petPane());
    await compute('pet');
    expect(sizeOf('pet')).toEqual([3.16, 1.58]);

    showPanes(...layout());
    paint(imageIdOf('pet', 5), 6, 3);
    expect(outdated()).toEqual(['pet']);
    await update(active);
    expect(sizeOf('pet')).toEqual([6.32, 3.16]);
    expect(lineOn('pet').metadata.referencedImageId).toBe(imageIdOf('pet', 5));
    expect(outdated()).toEqual([]);
    expect(lines()).toHaveLength(1);
  });

  it('one search updates the lines on both series', async () => {
    showPanes(petPane());
    await compute('pet');
    showPanes(ctPane());
    await compute('ct');
    expect(lines()).toHaveLength(2);

    showPanes(fusionPane());
    paint(imageIdOf('pet', 5), 6, 3);
    search.mockClear();
    await update('fusion');
    expect(search).toHaveBeenCalledTimes(1);
    expect([sizeOf('ct'), sizeOf('pet')]).toEqual([
      [6.32, 3.16],
      [6.32, 3.16],
    ]);
    expect(outdated()).toEqual([]);
  });

  it('Compute in the fusion viewport updates the line on the PET, and adds none on the CT', async () => {
    showPanes(petPane());
    await compute('pet');
    const [{ annotationUID }] = lines();
    showPanes(fusionPane());
    paint(imageIdOf('pet', 5), 6, 3);
    run.mockClear();
    await compute('fusion');
    expect(lines()).toHaveLength(1);
    expect(sizeOf('pet')).toEqual([6.32, 3.16]);
    expect(outdated()).toEqual([]);
    expect(run).toHaveBeenCalledWith('jumpToMeasurement', { uid: annotationUID });
  });

  it('a line on another series that no viewport shows stays outdated, and is not lost', async () => {
    showPanes(petPane());
    await compute('pet');
    showPanes(ctPane());
    paint(imageIdOf('pet', 5), 6, 3);
    await update('ct');
    expect(outdated()).toEqual(['pet']);
    expect(sizeOf('pet')).toEqual([3.16, 1.58]);

    showPanes(petPane());
    await update('pet');
    expect(sizeOf('pet')).toEqual([6.32, 3.16]);
    expect(outdated()).toEqual([]);
  });

  it('a drag of one line leaves the other one where it is', async () => {
    showPanes(petPane());
    await compute('pet');
    showPanes(ctPane());
    await compute('ct');
    showPanes(fusionPane());
    paint(imageIdOf('pet', 5), 6, 3);
    await update('fusion');
    const before = JSON.stringify(pointsOf('ct'));
    // Cornerstone moves a whole line by adding to its points in place (`_dragModifyCallback`).
    pointsOf('pet').forEach(point => (point[0] += 5));
    expect(JSON.stringify(pointsOf('ct'))).toBe(before);
  });
});

describe('a mask on another series than the one that a reformatted viewport shows', () => {
  /** The line is in the plane of the axes, so that a viewport in that plane draws it. */
  const expectAxialLine = (series: string, z: number) => {
    const { metadata } = lineOn(series);
    expect(Math.abs(metadata.viewPlaneNormal[2])).toBeCloseTo(1);
    expect(pointsOf(series).map(point => point[2])).toEqual([z, z, z, z]);
    // The rules by which Cornerstone draws it: the slice and plane, then what the viewport shows.
    const isDrawnAt = (focalPoint: Point, viewPlaneNormal: Point) =>
      cstUtils.planar.filterAnnotationsWithinSlice(
        lines(),
        { focalPoint, viewPlaneNormal } as never,
        1
      ).length === 1;
    const [[x]] = pointsOf(series);
    expect(isDrawnAt([0, 0, z], [0, 0, -1])).toBe(true);
    expect(isDrawnAt([0, 0, z + 5], [0, 0, -1])).toBe(false);
    expect(isDrawnAt([x, 0, 0], [-1, 0, 0])).toBe(false);
    const axial = createPane('axial', [series], AXIAL);
    const { annotationUID } = lineOn(series);
    expect(context.forViewport(axial as never).inspect({ annotationUID }).visible).toBe(true);
  };

  it.each([
    ['axial', AXIAL],
    ['coronal', { row: [1, 0, 0] as Point, column: [0, 0, -1] as Point }],
    ['sagittal, as it was acquired', SAGITTAL],
  ])('measures an axial mask in a %s viewport of a sagittal series', async (_, plane) => {
    await addSeries('t1', { ...SAGITTAL, step: [1, 0, 0], slices: SIZE });
    await addSeries('t2', { ...AXIAL, step: [0, 0, 5], slices: 4 });
    addMask('t2');
    paint(imageIdOf('t2', 2), 6, 3);
    showPanes(createPane('t1', ['t1'], plane));
    await compute('t1');
    expect(told()).toEqual([]);
    expect(sizeOf('t1')).toEqual([6.32, 3.16]);
    expectAxialLine('t1', 10);
    expect(run).toHaveBeenCalledWith('jumpToMeasurement', { uid: lineOn('t1').annotationUID });

    paint(imageIdOf('t2', 1), 3, 2);
    await update('t1');
    expect(sizeOf('t1')).toEqual([3.16, 1.58]);
    expectAxialLine('t1', 5);
    expect(outdated()).toEqual([]);
  });

  it('does not take a small segment for one in the plane of an image that it barely crosses', async () => {
    // The segment goes from x = 9.5 to 12.5, less than half a slice from the image at x = 11.
    await addSeries('t1', { ...SAGITTAL, step: [5.5, 0, 0], slices: 6 });
    await addSeries('t2', { ...AXIAL, step: [0, 0, 5], slices: 4 });
    addMask('t2');
    paint(imageIdOf('t2', 2), 3, 2);
    showPanes(createPane('t1', ['t1'], AXIAL));
    await compute('t1');
    expect(sizeOf('t1')).toEqual([3.16, 1.58]);
    expectAxialLine('t1', 10);
  });

  it('measures a PET mask halfway between two images of the CT, in a sagittal fusion', async () => {
    await addSeries('ct', { ...AXIAL, step: [0, 0, 2], slices: 8 });
    await addSeries('pet', { ...AXIAL, step: [0, 0, 3], slices: 6 });
    addMask('pet');
    paint(imageIdOf('pet', 1), 6, 3);
    showPanes(createPane('fusion', ['ct', 'pet'], SAGITTAL));
    await compute('fusion');
    expect(told()).toEqual([]);
    expect(sizeOf('ct')).toEqual([6.32, 3.16]);
    expectAxialLine('ct', 3);
    expect([imageIdOf('ct', 1), imageIdOf('ct', 2)]).toContain(
      lineOn('ct').metadata.referencedImageId
    );
  });
});

describe('a series with a tilted gantry', () => {
  const tilted = (degrees: number): Series => {
    const angle = (degrees * Math.PI) / 180;
    return {
      row: [1, 0, 0],
      column: [0, Math.cos(angle), -Math.sin(angle)],
      step: [0, 0, 2],
      slices: 8,
    };
  };

  it.each([2, 3, 15, 25])(
    'measures a segment at %s degrees in a sagittal viewport, on its own image',
    async degrees => {
      await addSeries('ct', tilted(degrees));
      addMask('ct');
      paint(imageIdOf('ct', 2), 6, 3);
      showPanes(createPane('sagittal', ['ct'], SAGITTAL));
      await compute('sagittal');
      expect(told()).toEqual([]);
      expect(sizeOf('ct')).toEqual([6.32, 3.16]);
      expect(lineOn('ct').metadata.referencedImageId).toBe(imageIdOf('ct', 2));

      paint(imageIdOf('ct', 5), 3, 2);
      await update('sagittal');
      expect(sizeOf('ct')).toEqual([3.16, 1.58]);
      expect(lineOn('ct').metadata.referencedImageId).toBe(imageIdOf('ct', 5));
      expect(outdated()).toEqual([]);
    }
  );
});

describe('a segment without two perpendicular axes', () => {
  beforeEach(async () => {
    await addSeries('ct', { ...AXIAL, step: [0, 0, 1], slices: 4 });
    addMask('ct');
    showPanes(createPane('axial', ['ct'], AXIAL));
  });
  const { DefaultHistoryMemo } = csUtils.HistoryMemo;

  it('says so to a reader who asked, and draws nothing', async () => {
    paint(imageIdOf('ct', 1), 4, 2);
    await compute('axial');
    expect(told()).toEqual(['segment-bidirectional-no-axes']);
    expect(lines()).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('takes the outdated line away when a reader measures, as one step of Undo', async () => {
    paint(imageIdOf('ct', 1), 3, 2);
    await compute('axial');
    const [line] = lines();
    paint(imageIdOf('ct', 1), 4, 2);

    // Nobody asked: the line stays, out of date, without a message.
    await update('axial');
    expect(lines()).toEqual([line]);
    expect(outdated()).toEqual(['ct']);
    expect(told()).toEqual([]);

    await compute('axial');
    expect(told()).toEqual(['segment-bidirectional-no-axes']);
    expect(lines()).toEqual([]);

    DefaultHistoryMemo.undo();
    expect(lines()).toEqual([line]);
    expect(outdated()).toEqual(['ct']);
  });

  it('leaves a locked line', async () => {
    paint(imageIdOf('ct', 1), 3, 2);
    await compute('axial');
    const [line] = lines();
    paint(imageIdOf('ct', 1), 4, 2);
    annotation.get(line.annotationUID).lock();
    await compute('axial');
    expect(lines()).toEqual([line]);
    expect(told()).toContain('segment-bidirectional-no-axes');
  });

  it('takes no line away through a viewport that may not edit', async () => {
    paint(imageIdOf('ct', 1), 3, 2);
    await compute('axial');
    const [line] = lines();
    paint(imageIdOf('ct', 1), 4, 2);
    context.forViewport(panes.axial as never).configure({ editing: false });
    await compute('axial');
    expect(lines()).toEqual([line]);
    expect(outdated()).toEqual(['ct']);
  });

  it('compares a line that no viewport shows once', async () => {
    await addSeries('other', { ...AXIAL, step: [0, 0, 1], slices: 4 });
    paint(imageIdOf('ct', 1), 3, 2);
    await compute('axial');
    showPanes(createPane('other', ['other'], AXIAL));
    paint(imageIdOf('ct', 1), 4, 2);
    search.mockClear();
    await update('other');
    await update('other');
    expect(search).toHaveBeenCalledTimes(1);
    expect(outdated()).toEqual(['ct']);
  });

  it('compares a locked line once', async () => {
    paint(imageIdOf('ct', 1), 3, 2);
    await compute('axial');
    paint(imageIdOf('ct', 1), 4, 2);
    annotation.get(lines()[0].annotationUID).lock();
    search.mockClear();
    await update('axial');
    await update('axial');
    expect(search).toHaveBeenCalledTimes(1);
  });
});

describe('an edit of another segment while the search runs, with the statistics handler', () => {
  const { triggerSegmentationDataModified } = segmentation.triggerSegmentationEvents;
  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      await new Promise(resolve => setTimeout(resolve, 2));
    }
  };

  it('does not leave the line of the first one outdated', async () => {
    await addSeries('ct', { ...AXIAL, step: [0, 0, 1], slices: 4 });
    const volume = cache.getVolume('lineVolume:ct') as any;
    volume.load();
    volume.imageIds.forEach(id => volume.successCallback(id, cache.getImage(id)));
    addMask('ct');
    showPanes(createPane('axial', ['ct'], AXIAL));
    paint(imageIdOf('ct', 1), 3, 2);
    await compute('axial');

    const { Events } = csToolsEnums;
    const handler = setupSegmentStatisticsHandler(
      {
        displaySetService: {
          EVENTS: { DISPLAY_SET_UPDATED: 'updated' },
          subscribe: () => ({ unsubscribe: () => undefined }),
          getDisplaySetByUID: () => ({ isReconstructable: true, ...displaySetRegistry.get('ct') }),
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
          getSegmentation: segmentation.state.getSegmentation,
          getViewportIdsWithSegmentation: () => Object.keys(panes),
          computeSegmentStatistics: async () => ({ array: [], count: { name: 'count', value: 1 } }),
          setSegmentCachedStats: (segmentationId: string, segmentIndex: number, cachedStats) =>
            segmentation.updateSegment({ segmentationId, segmentIndex }, { cachedStats }),
        },
        customizationService: { getCustomization: () => undefined },
        viewportGridService: { getActiveViewportId: () => 'axial' },
        cornerstoneViewportService: {
          EVENTS: { VIEWPORT_DATA_CHANGED: 'data' },
          subscribe: () => ({ unsubscribe: () => undefined }),
          getCornerstoneViewport: (id: string) => panes[id],
        },
      } as never,
      { runCommand: (name: string, options: object) => actions[name](options) } as never,
      { debounceTime: 0 }
    );
    try {
      const answer = search.getMockImplementation();
      search.mockClear();
      search.mockImplementationOnce(async (...args) => {
        const found = await answer(...args);
        triggerSegmentationDataModified('mask', undefined, 2);
        return found;
      });
      paint(imageIdOf('ct', 2), 6, 3);
      await settle();
      // The first answer was dropped, and the segment was searched again.
      expect(search).toHaveBeenCalledTimes(2);
      expect(sizeOf('ct')).toEqual([6.32, 3.16]);
      expect(outdated()).toEqual([]);
    } finally {
      handler.unsubscribe();
    }
  });
});
