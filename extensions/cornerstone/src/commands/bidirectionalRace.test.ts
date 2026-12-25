/**
 * A search for the largest bidirectional, or an interpolation, that ends late,
 * with Cornerstone's own store, access rules and idea of what a viewport shows.
 * Only the worker is a stand-in. Also: which series and dimension group a line goes to.
 */
import { cache, displaySetRegistry, imageLoader, metaData, type Types } from '@cornerstonejs/core';
import {
  annotation,
  context,
  Enums,
  SegmentBidirectionalTool,
  segmentation,
  setReadOnly,
  utilities,
} from '@cornerstonejs/tools';

import segmentationCommands from './segmentation';
import { getOutdatedBidirectionals, markOutdated } from '../utils/outdatedBidirectionals';

jest.mock('@ohif/ui-next', () => ({ DiscardChanges: () => null }));
jest.mock('@ohif/i18n', () => ({ t: (key: string) => key }));
jest.mock('@ohif/extension-default', () => ({}));
// What the package does around its worker.
const mockFill = jest.fn();
jest.mock('@cornerstonejs/labelmap-interpolation', () => ({
  interpolate: ({ segmentationId, segmentIndex, ...options }) => {
    const { segmentation } = jest.requireActual('@cornerstonejs/tools');
    const segment = segmentation.get(segmentationId).segment(segmentIndex);
    return segmentation.modifySegment(segment, 'add', mockFill, options);
  },
}));
jest.mock('../utils/promptDimensionGroupScope', () => ({ promptDimensionGroupScope: jest.fn() }));
jest.mock('@cornerstonejs/tools', () => {
  const real = jest.requireActual('@cornerstonejs/tools');
  return {
    ...real,
    SegmentBidirectionalTool: { toolName: 'SegmentBidirectional', hydrate: jest.fn() },
    utilities: {
      ...real.utilities,
      segmentation: {
        ...real.utilities.segmentation,
        getUniqueSegmentIndices: () => [1],
        getSegmentLargestBidirectional: jest.fn(),
      },
    },
  };
});

const imageIds = ['race:0', 'race:1'];
/** `race:<slice>`, or `race:<slice>:<group>` of a 4D series. */
const plane = (type: string, imageId: string) =>
  type === 'TemporalPositionIdentifier' && String(imageId).startsWith('race:')
    ? imageId.split(':')[2]
    : type === 'imagePlaneModule' && String(imageId).startsWith('race:')
      ? {
          rows: 4,
          columns: 4,
          rowCosines: [1, 0, 0],
          columnCosines: [0, 1, 0],
          imageOrientationPatient: [1, 0, 0, 0, 1, 0],
          imagePositionPatient: [0, 0, Number(imageId.split(':')[1])],
          rowPixelSpacing: 1,
          columnPixelSpacing: 1,
          frameOfReferenceUID: 'FOR',
        }
      : undefined;

/** A pane of a 4D series. The tests move it on. */
function createPane() {
  const shown = { displaySetId: 'ct', dimensionGroupNumber: 1, sliceIndex: 0 };
  const viewport = {
    id: 'a',
    renderingEngineId: 'engine',
    type: 'planar',
    isDestroyed: false,
    isInAcquisitionPlane: () => true,
    getFrameOfReferenceUID: () => 'FOR',
    getViewReference: () => ({ ...shown, referencedImageId: imageIds[shown.sliceIndex] }),
    getDisplaySets: () => [{ displaySetId: shown.displaySetId, options: {} }],
  };
  return { shown, viewport };
}

const target = { segmentationId: 'race', segmentIndex: 1, viewportId: 'a' };
const search = utilities.segmentation.getSegmentLargestBidirectional as jest.Mock;
const largest = {
  segmentIndex: 1,
  majorAxis: [
    [0, 0, 0],
    [3, 0, 0],
  ],
  minorAxis: [
    [1, 0, 0],
    [1, 2, 0],
  ],
};

/** One labelmap over the two slices, which all dimension groups share. Returns its images. */
function addMask() {
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  segmentation.addSegmentations([
    {
      segmentationId: 'race',
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: { imageIds: frames.map(({ imageId }) => imageId), referencedImageIds: imageIds },
      },
      segments: { 1: { label: 'Tumor' } },
    },
  ]);
  return frames;
}

/** A bidirectional of the segment, as `hydrate` stores it for one dimension group of a series. */
const addLine = (
  annotationUID: string,
  group: number | undefined,
  points = [[9, 9, 9]],
  series = 'ct'
) =>
  annotation.state.addAnnotation({
    annotationUID,
    metadata: {
      toolName: 'SegmentBidirectional',
      segmentationId: 'race',
      segmentIndex: 1,
      FrameOfReferenceUID: 'FOR',
      displaySetId: series,
      dimensionGroupNumber: group,
    },
    data: { handles: { points } },
  } as never);

describe.each([
  ['runSegmentBidirectional', true],
  ['updateSegmentBidirectional', false],
] as const)('%s with a search that ends late', (command, asked) => {
  let pane: ReturnType<typeof createPane>;
  const show = jest.fn();
  const services = {
    uiNotificationService: { show },
    viewportGridService: { getActiveViewportId: () => 'a' },
    segmentationService: {
      getSegmentation: segmentation.state.getSegmentation,
      getImport: () => undefined,
    },
    cornerstoneViewportService: { getCornerstoneViewport: () => pane.viewport },
  };
  const { actions } = segmentationCommands({
    servicesManager: { services },
    commandsManager: { run: jest.fn() },
  } as never);

  beforeAll(() => metaData.addProvider(plane, 10000));
  beforeEach(() => {
    jest.clearAllMocks();
    pane = createPane();
    addMask();
    addLine('drawn', 1);
  });
  afterEach(() => {
    annotation.state.removeAllAnnotations();
    segmentation.removeAllSegmentations();
  });
  afterAll(() => metaData.removeProvider(plane));

  /** Runs the command, and lets `meanwhile` happen before the worker answers. */
  async function during(meanwhile: () => void) {
    let answer: (found: unknown[]) => void;
    search.mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
    const running = actions[command](target);
    expect(search).toHaveBeenCalledTimes(1);
    meanwhile();
    answer([largest]);
    return running;
  }

  it.each([
    ['cine shows another dimension group', () => (pane.shown.dimensionGroupNumber = 2)],
    ['the pane shows another series', () => (pane.shown.displaySetId = 'pt')],
    [
      'the pane was mounted again',
      () => {
        pane.viewport.isDestroyed = true;
        pane = createPane();
      },
    ],
    [
      'the segment was painted',
      () => segmentation.triggerSegmentationEvents.triggerSegmentationDataModified('race', [0], 1),
    ],
  ])('draws nothing when %s, and tells only a reader who asked', async (_, meanwhile) => {
    await during(meanwhile);
    expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
    expect(show.mock.calls.map(([{ id }]) => id)).toEqual(
      asked ? ['cornerstone-refused-changedWhileRunning'] : []
    );
  });

  it('draws nothing and says nothing when the pane is gone', async () => {
    await during(() => (pane.viewport.isDestroyed = true));
    expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });

  it('draws after a scroll in the same series, and after a change of its statistics', async () => {
    await during(() => {
      pane.shown.sliceIndex = 1;
      segmentation.updateSegment(target, { cachedStats: { volume: 1 } });
    });
    expect(SegmentBidirectionalTool.hydrate).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
  });

  if (asked) {
    return;
  }

  const axes = [...largest.majorAxis, ...largest.minorAxis];

  // The statistics handler measures the segment again when the answer is `false`.
  it.each([
    [
      'the segment was painted',
      () => segmentation.triggerSegmentationEvents.triggerSegmentationDataModified('race', [0], 1),
    ],
    [
      'the whole mask was changed',
      () => segmentation.triggerSegmentationEvents.triggerSegmentationDataModified('race', [0]),
    ],
    ['a segment was added', () => segmentation.addSegment('race', { segmentIndex: 2 })],
    [
      'the segmentation was renamed',
      () =>
        segmentation.updateSegmentations([
          { segmentationId: 'race', payload: { label: 'Other name' } },
        ]),
    ],
    [
      // One shape for all groups: the next search is right in whatever group shows.
      'the segment was painted and cine went on',
      () => {
        pane.shown.dimensionGroupNumber = 2;
        segmentation.triggerSegmentationEvents.triggerSegmentationDataModified('race', [0], 1);
      },
    ],
  ])('asks to be run again when %s during the search', async (_, meanwhile) => {
    const again = (await during(meanwhile)) === false;
    const isDrawn = (SegmentBidirectionalTool.hydrate as jest.Mock).mock.calls.length === 1;
    expect([again, isDrawn]).toEqual([true, false]);
    expect(show).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing changed', () => undefined],
    ['the pane is gone', () => (pane.viewport.isDestroyed = true)],
    ['cine shows another dimension group', () => (pane.shown.dimensionGroupNumber = 2)],
    ['the pane shows another series', () => (pane.shown.displaySetId = 'pt')],
  ])('does not ask to be run again when %s', async (_, meanwhile) => {
    expect(await during(meanwhile)).not.toBe(false);
  });

  it.each([
    ['dimension group', 2, 'ct'],
    ['series', 1, 'pt'],
  ])(
    'measures the line on display again when that of another %s has the new axes already',
    async (_, group, series) => {
      addLine('other', group, axes, series);
      await during(() => undefined);
      expect(SegmentBidirectionalTool.hydrate).toHaveBeenCalledTimes(1);
    }
  );

  it('leaves the line on display when it has the new axes, whatever others have', async () => {
    annotation.state.removeAllAnnotations();
    addLine('other phase', 2);
    addLine('drawn', 1, axes);
    await during(() => undefined);
    expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
  });

  it.each([
    ['dimension group', () => (pane.shown.dimensionGroupNumber = 2)],
    ['series', () => (pane.shown.displaySetId = 'pt')],
  ])('starts no line on a %s that has none', async (_, show) => {
    show();
    await actions[command](target);
    expect(search).not.toHaveBeenCalled();
    expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
  });

  it.each([
    ['deleted', () => annotation.state.removeAnnotation('drawn')],
    ['locked', () => annotation.get('drawn').lock()],
    ['hidden', () => annotation.get('drawn').display.setVisible(false)],
    [
      'replaced under its UID',
      () => {
        annotation.state.removeAnnotation('drawn');
        addLine('drawn', 1);
      },
    ],
  ])('neither draws nor says anything when the line was %s meanwhile', async (_, change) => {
    addLine('other phase', 2);
    await during(change);
    expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });
});

describe('a mask on a video, which has a shape for each frame', () => {
  const shown = { frame: imageIds[0] };
  const viewport = {
    ...createPane().viewport,
    type: 'video',
    getCurrentImageId: () => shown.frame,
    getViewReference: () => ({ displaySetId: 'ct', referencedImageId: shown.frame }),
  };
  const { actions } = segmentationCommands({
    servicesManager: {
      services: {
        viewportGridService: { getActiveViewportId: () => 'a' },
        segmentationService: {
          getSegmentation: () => ({
            source: { displaySetId: 'ct' },
            representationData: { Labelmap: { referencedImageIds: imageIds } },
          }),
        },
        displaySetService: {
          getDisplaySetByUID: () => ({ displaySetInstanceUID: 'ct', viewportType: 'video' }),
        },
        cornerstoneViewportService: {
          getViewportIds: () => ['a'],
          getCornerstoneViewport: () => viewport,
        },
      },
    },
    commandsManager: { run: jest.fn() },
  } as never);

  beforeAll(() => metaData.addProvider(plane, 10000));
  beforeEach(() => {
    jest.clearAllMocks();
    [shown.frame] = imageIds;
    addMask();
    addLine('drawn', undefined);
    markOutdated([annotation.state.getAnnotation('drawn')]);
  });
  afterEach(() => {
    annotation.state.removeAllAnnotations();
    segmentation.removeAllSegmentations();
    search.mockReset();
  });
  afterAll(() => metaData.removeProvider(plane));

  it.each([
    ['is not drawn on another frame that shows by then', imageIds[1], 0],
    ['is drawn on its frame', imageIds[0], 1],
  ])('its bidirectional %s', async (_, frameThen, times) => {
    search.mockImplementationOnce(async () => {
      shown.frame = frameThen;
      return [largest];
    });
    expect(await actions.updateSegmentBidirectional(target)).not.toBe(false);
    expect(SegmentBidirectionalTool.hydrate).toHaveBeenCalledTimes(times);
  });
});

describe('a pane that draws a 4D PET over a CT', () => {
  /** The image of a slice in a dimension group of the PET. */
  const petImage = (slice: number, group: number) => `race:${slice}:${group}`;
  const pet = {
    volumeId: 'pet-volume',
    dimensionGroupNumber: 1,
    numDimensionGroups: 2,
    isDynamicVolume: () => true,
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    spacing: [1, 1, 1],
    getDimensionGroupImageIds: (group: number) => [0, 1].map(slice => petImage(slice, group)),
  };
  const displaySets = {
    pet: { displaySetInstanceUID: 'pet', volumeId: 'pet-volume', isDynamicVolume: true },
    ct: { displaySetInstanceUID: 'ct', volumeId: 'ct-volume' },
  };
  // The pane is on slice 0, and its own view names the CT without a group. The axes are on slice 1.
  const viewport = {
    ...createPane().viewport,
    getViewReference: () => ({ displaySetId: 'ct', sliceIndex: 0, referencedImageId: 'race:0' }),
    getViewState: () => ({}),
  };
  const onSlice = (z: number) => ({
    ...largest,
    majorAxis: largest.majorAxis.map(([x, y]) => [x, y, z]),
    minorAxis: largest.minorAxis.map(([x, y]) => [x, y, z]),
  });
  let maskOn: keyof typeof displaySets;
  /** The dimension groups that the mask has images of. */
  let maskedGroups: number[];
  const show = jest.fn();
  const { actions } = segmentationCommands({
    servicesManager: {
      services: {
        uiNotificationService: { show },
        viewportGridService: { getActiveViewportId: () => 'a' },
        segmentationService: {
          getSegmentation: () => ({
            source: { displaySetId: maskOn },
            representationData: {
              Labelmap: {
                referencedImageIds: maskedGroups.flatMap(pet.getDimensionGroupImageIds),
              },
            },
          }),
        },
        displaySetService: { getDisplaySetByUID: (id: string) => displaySets[id] },
        cornerstoneViewportService: {
          getViewportIds: () => ['a'],
          getCornerstoneViewport: () => viewport,
        },
      },
    },
    commandsManager: { run: jest.fn() },
  } as never);
  /** What the command told `hydrate` of the place of the line. */
  const places = () =>
    (SegmentBidirectionalTool.hydrate as jest.Mock).mock.calls.map(([, , options]) => {
      const { segmentIndex: _index, segmentationId: _id, ...place } = options;
      return place;
    });
  const placeInGroup = (group: number) => ({
    displaySetId: 'pet',
    dimensionGroupNumber: group,
    referencedImageId: petImage(1, group),
    viewPlaneNormal: [0, 0, -1],
    viewUp: [-0, -1, -0],
  });

  beforeAll(() => metaData.addProvider(plane, 10000));
  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation(id => (id === pet.volumeId ? pet : undefined) as never);
    maskOn = 'pet';
    maskedGroups = [1, 2];
    addMask();
    search.mockResolvedValue([onSlice(1)]);
  });
  afterEach(() => {
    annotation.state.removeAllAnnotations();
    segmentation.removeAllSegmentations();
    search.mockReset();
    (cache.getVolume as jest.Mock).mockRestore();
  });
  afterAll(() => metaData.removeProvider(plane));

  it('puts the line of a PET mask on the group on display, and on the image that has the axes', async () => {
    for (const group of [1, 2]) {
      pet.dimensionGroupNumber = group;
      await actions.runSegmentBidirectional(target);
    }
    expect(places()).toEqual([placeInGroup(1), placeInGroup(2)]);
  });

  it('measures only the line of the group on display again', async () => {
    pet.dimensionGroupNumber = 2;
    addLine('group 1', 1, undefined, 'pet');
    addLine('of the CT', undefined);
    await actions.updateSegmentBidirectional(target);
    expect(search).not.toHaveBeenCalled();

    addLine('group 2', 2, undefined, 'pet');
    await actions.updateSegmentBidirectional(target);
    expect(places()).toEqual([{ annotationUID: 'group 2', ...placeInGroup(2) }]);
  });

  it.each([
    ['asks to be run again after an edit during the search', 1, true],
    ['does not when another group shows by then, which has a shape of its own', 2, false],
  ])('%s', async (_, groupThen, again) => {
    pet.dimensionGroupNumber = 1;
    addLine('group 1', 1, undefined, 'pet');
    search.mockImplementationOnce(async () => {
      pet.dimensionGroupNumber = groupThen;
      segmentation.triggerSegmentationEvents.triggerSegmentationDataModified('race', [0], 1);
      return [onSlice(1)];
    });
    expect((await actions.updateSegmentBidirectional(target)) === false).toBe(again);
    expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
  });

  it('gives the group on display a line of its own beside one of the CT, which has another shape', async () => {
    pet.dimensionGroupNumber = 1;
    // The CT has an image with the axes too, so the line could go there.
    const volumes = {
      [pet.volumeId]: pet,
      'ct-volume': { isDynamicVolume: () => false, imageIds },
    };
    (cache.getVolume as jest.Mock).mockImplementation(id => volumes[id]);
    addLine('of the CT', undefined);
    await actions.runSegmentBidirectional(target);
    expect(places()).toEqual([placeInGroup(1)]);
  });

  it('takes away only the line of the group on display when the segment has no axes there', async () => {
    pet.dimensionGroupNumber = 1;
    addLine('group 1', 1, undefined, 'pet');
    addLine('group 2', 2, undefined, 'pet');
    markOutdated(annotation.state.getAllAnnotations());
    search.mockResolvedValue([]);
    await actions.runSegmentBidirectional(target);
    expect(annotation.state.getAllAnnotations().map(line => line.annotationUID)).toEqual([
      'group 2',
    ]);
    expect(show.mock.calls.map(([{ id }]) => id)).toEqual(['segment-bidirectional-no-axes']);
  });

  it('draws nothing when no image of the group has the axes, and says so to a reader who asked', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    addLine('group', pet.dimensionGroupNumber, undefined, 'pet');
    search.mockResolvedValue([onSlice(7)]);
    await actions.runSegmentBidirectional(target);
    expect(show.mock.calls.map(([{ id }]) => id)).toEqual(['segment-bidirectional-failed']);
    await expect(actions.updateSegmentBidirectional(target)).rejects.toThrow('has the axes');
    expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each([
    ['a CT mask', 'ct', [1, 2]],
    ['one PET mask for all groups, whose shape is the same in each', 'pet', [1]],
  ] as const)(
    'keeps the one line of %s, whatever group the PET shows',
    async (_, series, groups) => {
      maskOn = series;
      maskedGroups = [...groups];
      addLine('of the CT', undefined);
      await actions.runSegmentBidirectional(target);
      pet.dimensionGroupNumber = 2;
      if (series === 'pet') {
        markOutdated([annotation.state.getAnnotation('of the CT')]);
      }
      await actions.updateSegmentBidirectional(target);
      expect(places()).toEqual([{}, {}]);
    }
  );
});

describe('a pane in another plane than the images', () => {
  const grid = { direction: [1, 0, 0, 0, 1, 0, 0, 0, 1], spacing: [1, 1, 1] };
  const phase = (group: number) => [0, 1].map(slice => `race:${slice}:${group}`);
  const volumes = {
    ct: { ...grid, isDynamicVolume: () => false, imageIds },
    pet: { ...grid, isDynamicVolume: () => true, getDimensionGroupImageIds: phase },
  };
  const old = [[9, 9, 9]];
  const onSlice = (z: number) => ({
    ...largest,
    majorAxis: largest.majorAxis.map(([x, y]) => [x, y, z]),
    minorAxis: largest.minorAxis.map(([x, y]) => [x, y, z]),
  });
  let series: keyof typeof volumes;
  let group: number | undefined;
  let panes: Record<string, ReturnType<typeof createPane>['viewport']>;
  const pane = (id: string, isInAcquisitionPlane: boolean, ownGroup?: number) => ({
    ...createPane().viewport,
    id,
    isInAcquisitionPlane: () => isInAcquisitionPlane,
    getViewReference: () =>
      ({ displaySetId: series, dimensionGroupNumber: ownGroup ?? group }) as never,
    getDisplaySets: () => [{ displaySetId: series, options: {} }],
  });
  const show = jest.fn();
  const run = jest.fn();
  const { actions } = segmentationCommands({
    servicesManager: {
      services: {
        uiNotificationService: { show },
        viewportGridService: { getActiveViewportId: () => 'a' },
        segmentationService: {
          getSegmentation: () => ({
            source: { displaySetId: series },
            // The mask of the 4D series has images, and so a shape, for each phase.
            representationData: { Labelmap: { referencedImageIds: [1, 2].flatMap(phase) } },
          }),
        },
        displaySetService: {
          getDisplaySetByUID: (id: string) => ({
            displaySetInstanceUID: id,
            volumeId: id,
            isDynamicVolume: id === 'pet',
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
  const hydrate = SegmentBidirectionalTool.hydrate as jest.Mock;
  const line = (uid: string) => annotation.state.getAnnotation(uid);
  const isOutdated = (uid: string) => getOutdatedBidirectionals().includes(line(uid));
  const showSeries = (id: keyof typeof volumes, dimensionGroupNumber?: number) => {
    series = id;
    group = dimensionGroupNumber;
  };

  beforeAll(() => metaData.addProvider(plane, 10000));
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(cache, 'getVolume').mockImplementation(id => volumes[id] as never);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    panes = { a: pane('a', false), axial: pane('axial', true) };
    addMask();
    search.mockResolvedValue([onSlice(1)]);
    // As Cornerstone's, for the line of the series and group that the pane shows.
    hydrate.mockImplementation((id, axes) => {
      const { dimensionGroupNumber } = panes[id].getViewReference();
      const drawn = annotation.state
        .getAllAnnotations()
        .find(({ metadata }) => metadata.dimensionGroupNumber === dimensionGroupNumber);
      drawn.data.handles.points = axes.flat();
      return drawn;
    });
  });
  afterEach(() => {
    annotation.state.removeAllAnnotations();
    segmentation.removeAllSegmentations();
    search.mockReset();
    hydrate.mockReset();
    jest.restoreAllMocks();
  });
  afterAll(() => metaData.removeProvider(plane));

  describe.each([
    ['a CT mask', 'ct', undefined, 'race:1'],
    ['the phase on display of a 4D mask', 'pet', 2, 'race:1:2'],
  ] as const)('of %s', (_, id, dimensionGroupNumber, referencedImageId) => {
    beforeEach(() => {
      showSeries(id, dimensionGroupNumber);
      addLine('drawn', dimensionGroupNumber, old, id);
    });

    it.each(['runSegmentBidirectional', 'updateSegmentBidirectional'] as const)(
      '%s puts the line on the image that has the axes, in the plane of that image',
      async command => {
        await actions[command](target);
        expect(hydrate.mock.calls).toEqual([
          [
            'a',
            [onSlice(1).majorAxis, onSlice(1).minorAxis],
            {
              segmentationId: 'race',
              segmentIndex: 1,
              annotationUID: 'drawn',
              displaySetId: id,
              dimensionGroupNumber,
              referencedImageId,
              viewPlaneNormal: [0, 0, -1],
              viewUp: [-0, -1, -0],
            },
          ],
        ]);
        expect(show).not.toHaveBeenCalled();
      }
    );

    it.each([
      ['runSegmentBidirectional', ['segment-bidirectional-failed']],
      ['updateSegmentBidirectional', []],
    ] as const)(
      '%s leaves the line outdated when no image has the axes, until a pane can draw them',
      async (command, told) => {
        search.mockResolvedValue([onSlice(7)]);
        // The statistics log what the automatic one throws. The reader hears of the other one.
        await actions[command](target).catch(error =>
          expect(error.message).toContain('has the axes')
        );
        expect(show.mock.calls.map(([{ id }]) => id)).toEqual(told);
        expect(hydrate).not.toHaveBeenCalled();
        expect(run).not.toHaveBeenCalled();
        expect(line('drawn').data.handles.points).toEqual(old);
        expect(isOutdated('drawn')).toBe(true);

        // The plane of the images needs no image to be named.
        await actions[command]({ ...target, viewportId: 'axial' });
        expect(hydrate).toHaveBeenCalledTimes(1);
        expect(isOutdated('drawn')).toBe(false);
      }
    );
  });

  it('takes no image for a group that the series does not have', async () => {
    showSeries('ct', 2);
    addLine('drawn', 2, old);
    await expect(actions.updateSegmentBidirectional(target)).rejects.toThrow('has the axes');
    expect(hydrate).not.toHaveBeenCalled();
  });

  it('keeps the outdated line of the phase in another pane, which has a shape of its own', async () => {
    showSeries('pet', 1);
    panes.axial = pane('axial', true, 2);
    addLine('phase 1', 1, old, 'pet');
    addLine('phase 2', 2, old, 'pet');
    markOutdated([line('phase 1'), line('phase 2')]);
    const beside = context.forViewport(panes.axial as never);
    expect(beside.check('edit', { annotationUID: 'phase 2' }).allowed).toBe(true);
    await actions.runSegmentBidirectional(target);
    await actions.updateSegmentBidirectional(target);
    expect(hydrate).toHaveBeenCalledTimes(1);
    expect(line('phase 2').data.handles.points).toEqual(old);
    expect(['phase 1', 'phase 2'].filter(isOutdated)).toEqual(['phase 2']);
  });

  it('writes nothing through another pane when it may not edit itself', async () => {
    showSeries('ct');
    addLine('drawn', undefined, old);
    markOutdated([line('drawn')]);
    context.forViewport(panes.a as never).configure({ editing: false });
    const mayEdit = (id: string) =>
      context.forViewport(panes[id] as never).check('edit', { annotationUID: 'drawn' }).allowed;
    expect(['a', 'axial'].map(mayEdit)).toEqual([false, true]);
    await actions.updateSegmentBidirectional(target);
    expect(hydrate).not.toHaveBeenCalled();
    expect(isOutdated('drawn')).toBe(true);
  });

  describe('with a line that is locked or hidden', () => {
    const unlock = () => annotation.get('drawn').unlock();
    const update = () => actions.updateSegmentBidirectional(target);
    const newAxes = [...onSlice(1).majorAxis, ...onSlice(1).minorAxis];
    const addLocked = (points: number[][], id: 'ct' | 'pet' = 'ct', phaseOfLine?: number) => {
      showSeries(id, id === 'pet' ? 1 : undefined);
      addLine('drawn', phaseOfLine, points, id);
      annotation.get('drawn').lock();
    };

    it('compares an outdated one once, and leaves its axes', async () => {
      addLocked(old);
      markOutdated([line('drawn')]);
      await update();
      await update();
      expect(search).toHaveBeenCalledTimes(1);
      expect(isOutdated('drawn')).toBe(true);
      expect(line('drawn').data.handles.points).toEqual(old);

      // Unlocked, it is measured as any other.
      annotation.get('drawn').unlock();
      await update();
      expect(hydrate).toHaveBeenCalledTimes(1);
      expect(isOutdated('drawn')).toBe(false);
    });

    it.each([
      ['locked', () => undefined],
      ['hidden', () => (unlock(), annotation.get('drawn').display.setVisible(false))],
      ['editable', () => unlock()],
    ])('finds one right that is %s and has the axes, as after an undo', async (_, change) => {
      addLocked(newAxes);
      change();
      markOutdated([line('drawn')]);
      await update();
      expect(isOutdated('drawn')).toBe(false);
      expect(hydrate).not.toHaveBeenCalled();
    });

    it('that is right waits for a pane to draw it, not for another search', async () => {
      addLocked(newAxes);
      markOutdated([line('drawn')]);
      await update();
      await update();
      expect(search).toHaveBeenCalledTimes(1);
    });

    it('compares a hidden one once, and measures it again when it shows', async () => {
      addLocked(old);
      unlock();
      annotation.get('drawn').display.setVisible(false);
      markOutdated([line('drawn')]);
      await update();
      await update();
      expect(search).toHaveBeenCalledTimes(1);
      expect(hydrate).not.toHaveBeenCalled();
      expect(isOutdated('drawn')).toBe(true);

      annotation.get('drawn').display.setVisible(true);
      await update();
      expect(hydrate).toHaveBeenCalledTimes(1);
      expect(isOutdated('drawn')).toBe(false);
    });

    it('compares none with the shape of another phase', async () => {
      addLocked(newAxes, 'pet', 2);
      markOutdated([line('drawn')]);
      await update();
      expect(search).not.toHaveBeenCalled();
      expect(isOutdated('drawn')).toBe(true);
    });
  });
});

describe('the bidirectionals of a shape that all dimension groups of a PET share', () => {
  const image = (group: number, slice: number) => `race:${slice}:${group}`;
  const slices = (group: number) => [0, 1, 2].map(slice => image(group, slice));
  const pet = {
    volumeId: 'pet-volume',
    dimensionGroupNumber: 1,
    numDimensionGroups: 2,
    isDynamicVolume: () => true,
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    spacing: [1, 1, 1],
    getDimensionGroupImageIds: slices,
  };
  const displaySets = {
    pet: { volumeId: pet.volumeId, isDynamicVolume: true, imageIds: [1, 2].flatMap(slices) },
    ct: { imageIds },
  };
  /** A pane with the PET alone, pinned to a group, and one that draws the PET over a CT. */
  const pane = (id: string, shown: string[], pin?: number) => ({
    id,
    renderingEngineId: 'engine',
    type: 'planar',
    pin,
    isDestroyed: false,
    isInAcquisitionPlane: () => true,
    getFrameOfReferenceUID: () => 'FOR',
    getViewState() {
      return { dimensionGroupNumber: this.pin };
    },
    getViewReference() {
      return { displaySetId: shown[0], dimensionGroupNumber: this.pin };
    },
    getDisplaySets: () => shown.map(displaySetId => ({ displaySetId, options: {} })),
  });
  let panes: Record<string, ReturnType<typeof pane>>;
  const run = jest.fn();
  const show = jest.fn();
  const { actions } = segmentationCommands({
    servicesManager: {
      services: {
        uiNotificationService: { show },
        viewportGridService: { getActiveViewportId: () => 'a' },
        segmentationService: {
          getSegmentation: () => ({
            source: { displaySetId: 'pet' },
            // One image for each position: that of group 1.
            representationData: { Labelmap: { referencedImageIds: slices(1) } },
          }),
        },
        displaySetService: {
          // Strict, as the real service.
          getDisplaySetByUID: (id: string) => {
            if (typeof id !== 'string') {
              throw new Error(`getDisplaySetByUID: must be a string, you passed ${id}`);
            }
            return { displaySetInstanceUID: id, ...displaySets[id] };
          },
        },
        cornerstoneViewportService: {
          getViewportIds: () => Object.keys(panes),
          getCornerstoneViewport: (id: string) => panes[id],
        },
      },
    },
    commandsManager: { run },
  } as never);
  const hydrate = SegmentBidirectionalTool.hydrate as jest.Mock;
  /** What `hydrate` was told: the pane, the line and its place. */
  const moved = () =>
    hydrate.mock.calls.map(([paneId, , options]) => [
      paneId,
      options.annotationUID,
      options.dimensionGroupNumber,
      options.referencedImageId,
    ]);
  const line = (uid: string) => annotation.state.getAnnotation(uid);
  /** Those that still need the axes. The others are right once a pane has drawn them. */
  const outdated = () =>
    ['in 1', 'in 2', 'on the CT'].filter(uid => getOutdatedBidirectionals().includes(line(uid)));
  const onSlice = (z: number) => ({
    ...largest,
    majorAxis: largest.majorAxis.map(([x, y]) => [x, y, z]),
    minorAxis: largest.minorAxis.map(([x, y]) => [x, y, z]),
  });
  const onSlice2 = onSlice(2);
  const newAxes = [...onSlice2.majorAxis, ...onSlice2.minorAxis] as Types.Point3[];
  const update = () => actions.updateSegmentBidirectional(target);

  beforeAll(() => metaData.addProvider(plane, 10000));
  beforeEach(() => {
    jest.clearAllMocks();
    Object.entries(displaySets).forEach(([id, set]) => displaySetRegistry.add(id, set));
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation(id => (id === pet.volumeId ? pet : undefined) as never);
    pet.dimensionGroupNumber = 1;
    panes = { a: pane('a', ['pet'], 1) };
    addMask();
    addLine('in 1', 1, undefined, 'pet');
    addLine('in 2', 2, undefined, 'pet');
    markOutdated([line('in 1'), line('in 2')]);
    search.mockResolvedValue([onSlice(2)]);
    // As Cornerstone's: the line named, or the one of the pane, takes the axes.
    hydrate.mockImplementation((paneId, axes, { annotationUID }) => {
      const uid = annotationUID ?? (paneId === 'fusion' ? 'on the CT' : 'in 1');
      line(uid).data.handles.points = axes.flat();
      return line(uid);
    });
  });
  afterEach(() => {
    annotation.state.removeAllAnnotations();
    segmentation.removeAllSegmentations();
    Object.keys(displaySets).forEach(id => displaySetRegistry.remove(id));
    search.mockReset();
    hydrate.mockReset();
    (cache.getVolume as jest.Mock).mockRestore();
  });
  afterAll(() => metaData.removeProvider(plane));

  it('all take the axes of one search, each on its own series and group', async () => {
    panes.fusion = pane('fusion', ['ct', 'pet']);
    pet.dimensionGroupNumber = 2;
    addLine('on the CT', undefined);
    markOutdated([line('on the CT')]);
    await update();
    expect(search).toHaveBeenCalledTimes(1);
    expect(moved()).toEqual([
      // The panes place the lines of their own series and group.
      ['a', undefined, undefined, undefined],
      ['fusion', 'in 2', 2, image(2, 2)],
      ['fusion', undefined, undefined, undefined],
    ]);
    expect(outdated()).toEqual([]);

    // The shape is the same: a change of the group on display measures nothing.
    await update();
    expect(search).toHaveBeenCalledTimes(1);
  });

  it.each(['updateSegmentBidirectional', 'runSegmentBidirectional'] as const)(
    'do not move with one that is dragged, after %s gave them the same axes',
    async command => {
      panes.fusion = pane('fusion', ['ct', 'pet']);
      pet.dimensionGroupNumber = 2;
      await actions[command](target);
      expect(['in 1', 'in 2'].map(uid => line(uid).data.handles.points)).toEqual([
        newAxes,
        newAxes,
      ]);
      const before = JSON.stringify(newAxes);
      // Cornerstone drags a whole line by adding to its points in place (`_dragModifyCallback`).
      line('in 2').data.handles.points.forEach(point => (point[0] += 5));
      expect(JSON.stringify(line('in 1').data.handles.points)).toBe(before);
    }
  );

  it('stay outdated until a pane shows their group, and are searched for once until then', async () => {
    annotation.state.removeAnnotation('in 1');
    await update();
    await update();
    expect(search).toHaveBeenCalledTimes(1);
    expect(moved()).toEqual([]);
    expect(outdated()).toEqual(['in 2']);

    panes.fusion = pane('fusion', ['ct', 'pet']);
    pet.dimensionGroupNumber = 2;
    await update();
    expect(moved()).toEqual([['fusion', 'in 2', 2, image(2, 2)]]);
    expect(outdated()).toEqual([]);
  });

  it.each([
    ['locked', () => annotation.get('in 1').lock()],
    ['hidden', () => annotation.get('in 1').display.setVisible(false)],
    ['read-only', () => setReadOnly({ annotationUID: 'in 1' }, true)],
  ])('are compared and not touched when they are %s', async (_, protect) => {
    protect();
    await update();
    expect(moved()).toEqual([]);
    expect(outdated()).toEqual(['in 1', 'in 2']);

    // The same axes prove it right, though nobody may write it.
    line('in 1').data.handles.points = newAxes;
    markOutdated([line('in 1')]);
    await update();
    expect(moved()).toEqual([]);
    expect(outdated()).toEqual(['in 2']);

    // It waits for a pane to draw it, not for another search.
    search.mockClear();
    await update();
    expect(search).not.toHaveBeenCalled();
  });

  it('stay outdated when Cornerstone took the axes for another line', async () => {
    hydrate.mockReturnValue(line('in 2'));
    await update();
    expect(outdated()).toEqual(['in 1', 'in 2']);
  });

  const byReader: Types.Point3[] = [[1, 1, 1]];
  it.each([
    ['moved', () => (line('in 1').data.handles.points = byReader), byReader],
    ['removed', () => annotation.state.removeAnnotation('in 1'), undefined],
    [
      'replaced',
      () => {
        annotation.state.removeAnnotation('in 1');
        addLine('in 1', 1, byReader, 'pet');
      },
      byReader,
    ],
  ])(
    'are not overwritten when they were %s before or during the search',
    async (_, change, points) => {
      search.mockImplementationOnce(async () => {
        change();
        return [onSlice2];
      });
      await update();
      await update();
      expect(moved()).toEqual([]);
      expect(line('in 1')?.data.handles.points).toEqual(points);
    }
  );

  it('stay outdated when the shape changed again during the search, even to the same axes', async () => {
    line('in 1').data.handles.points = newAxes;
    markOutdated([line('in 1')]);
    search.mockImplementationOnce(async () => {
      segmentation.triggerSegmentationEvents.triggerSegmentationDataModified('race', [0], 1);
      markOutdated([line('in 1'), line('in 2')]);
      return [onSlice2];
    });
    await update();
    expect(outdated()).toEqual(['in 1', 'in 2']);
  });

  it.each([
    ['locked, its own', 'on the CT', () => annotation.get('on the CT').lock()],
    ['locked, of another series', 'in 2', () => annotation.get('in 2').lock()],
    ['hidden, of another series', 'in 2', () => annotation.get('in 2').display.setVisible(false)],
  ])(
    'get no other line in the place of one that is %s, when a reader measures',
    async (_, uid, protect) => {
      panes.fusion = pane('fusion', ['ct', 'pet']);
      pet.dimensionGroupNumber = 2;
      if (uid === 'on the CT') {
        addLine(uid, undefined);
      }
      protect();
      // As Cornerstone's answer, with its message to the reader.
      hydrate.mockReturnValue(undefined);
      await actions.runSegmentBidirectional({ ...target, viewportId: 'fusion' });
      expect(moved()).toEqual([
        uid === 'in 2'
          ? ['fusion', 'in 2', 2, image(2, 2)]
          : ['fusion', undefined, undefined, undefined],
      ]);
      expect(run).not.toHaveBeenCalled();
      expect(outdated()).toEqual(['in 1', 'in 2']);
    }
  );

  it('get no second line in a pane that draws one, where a reader measures', async () => {
    panes.fusion = pane('fusion', ['ct', 'pet']);
    pet.dimensionGroupNumber = 2;
    await actions.runSegmentBidirectional({ ...target, viewportId: 'fusion' });
    expect(moved()).toEqual([
      ['fusion', 'in 2', 2, image(2, 2)],
      // The other line of the shape, through the pane that shows its group and places it.
      ['a', undefined, undefined, undefined],
    ]);
    expect(run).toHaveBeenCalledWith('jumpToMeasurement', { uid: 'in 2' });
    expect(outdated()).toEqual([]);
  });

  it('are measured through a pane in another plane, whose own series has no image with the axes', async () => {
    annotation.state.removeAnnotation('in 1');
    panes.a = pane('a', ['ct']);
    panes.a.isInAcquisitionPlane = () => false;
    context.forViewport(panes.a as never).scope.configure({ annotation: {} });
    await actions.runSegmentBidirectional(target);
    expect(moved()).toEqual([['a', 'in 2', 2, image(2, 2)]]);
    expect(run).toHaveBeenCalledWith('jumpToMeasurement', { uid: 'in 2' });
    expect(show).not.toHaveBeenCalled();
    expect(outdated()).toEqual([]);
  });

  describe('with a line that names no series, as other code can add one', () => {
    const old = [[9, 9, 9]];
    beforeEach(() => {
      // It comes first, before a line that the pane can move.
      annotation.state.removeAllAnnotations();
      addLine('no series', undefined, old);
      delete line('no series').metadata.displaySetId;
    });

    it.each(['updateSegmentBidirectional', 'runSegmentBidirectional'] as const)(
      '%s settles the next line, and leaves that one outdated as it is',
      async command => {
        addLine('in 1', 1, old, 'pet');
        markOutdated([line('no series'), line('in 1')]);
        await actions[command](target);
        expect(moved()).toEqual([['a', undefined, undefined, undefined]]);
        expect(line('in 1').data.handles.points).toEqual(newAxes);
        expect(line('no series').data.handles.points).toEqual(old);
        expect(getOutdatedBidirectionals()).toEqual([line('no series')]);
      }
    );

    it('gives a reader who measures a line of the pane, not that one', async () => {
      hydrate.mockReturnValue({ annotationUID: 'new' });
      await actions.runSegmentBidirectional(target);
      expect(moved()).toEqual([['a', undefined, undefined, undefined]]);
      expect(run).toHaveBeenCalledWith('jumpToMeasurement', { uid: 'new' });
      expect(line('no series').data.handles.points).toEqual(old);
    });
  });

  it('are not put on the plane of a pane in another plane when no image has the axes', async () => {
    panes.a.isInAcquisitionPlane = () => false;
    // With such an image, the line goes there and keeps its own plane.
    await actions.runSegmentBidirectional(target);
    expect(moved()).toEqual([['a', 'in 1', 1, image(1, 2)]]);
    expect(show).not.toHaveBeenCalled();

    hydrate.mockClear();
    run.mockClear();
    markOutdated([line('in 1')]);
    search.mockResolvedValue([onSlice(7)]);
    await actions.runSegmentBidirectional(target);
    // Without a place, `hydrate` takes the plane of the pane.
    expect(moved()).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    expect(show.mock.calls.map(([{ id }]) => id)).toEqual(['segment-bidirectional-failed']);
    expect(line('in 1').data.handles.points).toEqual(newAxes);
    expect(outdated()).toContain('in 1');
  });

  it('get a second line where the series of the first has no image with the axes', async () => {
    annotation.state.removeAllAnnotations();
    addLine('on the CT', undefined);
    // The pane shows the PET alone, and lines of the CT belong there. The CT is not in the cache.
    context.forViewport(panes.a as never).scope.configure({ annotation: {} });
    expect(
      context.forViewport(panes.a as never).inspect({ annotationUID: 'on the CT' })
    ).toMatchObject({ eligible: true });
    hydrate.mockReturnValue({ annotationUID: 'new' });
    await actions.runSegmentBidirectional(target);
    expect(moved()).toEqual([['a', undefined, undefined, undefined]]);
    expect(run).toHaveBeenCalledWith('jumpToMeasurement', { uid: 'new' });
    expect(show).not.toHaveBeenCalled();
  });
});

describe('interpolateLabelmap of one mask that all dimension groups share', () => {
  let pane: ReturnType<typeof createPane>;
  let frames: ReturnType<typeof addMask>;
  const { actions } = segmentationCommands({
    servicesManager: {
      services: {
        uiNotificationService: { show: jest.fn() },
        viewportGridService: { getActiveViewportId: () => 'a' },
        segmentationService: {
          getSegmentation: segmentation.state.getSegmentation,
          getImport: () => undefined,
        },
        cornerstoneViewportService: { getCornerstoneViewport: () => pane.viewport },
      },
    },
    commandsManager: {},
  } as never);

  beforeAll(() => metaData.addProvider(plane, 10000));
  beforeEach(() => {
    pane = createPane();
    frames = addMask();
  });
  afterEach(() => segmentation.removeAllSegmentations());
  afterAll(() => metaData.removeProvider(plane));

  /** Runs it, and lets `meanwhile` happen before the worker fills the mask. */
  async function during(meanwhile: () => unknown) {
    let answer: (filled: Uint8Array) => void;
    mockFill.mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
    const running = actions.interpolateLabelmap(target);
    await Promise.resolve();
    await meanwhile();
    answer(new Uint8Array(32).fill(1));
    const stored = await running;
    const voxels = frames.flatMap(({ voxelManager }) => [...voxelManager.getScalarData()]);
    return { stored, filled: voxels.filter(Boolean).length };
  }

  it('is stored after cine showed another group', async () => {
    const result = await during(() => (pane.shown.dimensionGroupNumber = 2));
    expect(result).toEqual({ stored: true, filled: 32 });
  });

  const segment = () => segmentation.get('race').segment(1);
  it.each([
    ['locked', 0, () => segment().lock()],
    ['read-only', 0, () => setReadOnly({ segmentationId: 'race' }, true)],
    ['deleted', 0, () => segmentation.removeSegmentation('race')],
    [
      'painted',
      1,
      () =>
        segmentation.modifySegment(segment(), 'add', ({ mask }) => {
          const next = mask.slice();
          next[0] = 1;
          return next;
        }),
    ],
  ])('is refused when the mask was %s meanwhile', async (_, filled, change) => {
    expect(await during(change)).toEqual({ stored: false, filled });
  });

  describe("of a site's overwriteMode", () => {
    const { DefaultHistoryMemo } = jest.requireActual('@cornerstonejs/core').utilities.HistoryMemo;
    const siteMode = segmentation.getOverwriteMode();
    afterEach(() => segmentation.setOverwriteMode(siteMode));

    /** The voxels of the two slices, and how Cornerstone stores the segments. */
    const read = () => ({
      slices: frames.map(({ voxelManager }) => [...voxelManager.getScalarData()].join('')),
      ...(({ labelmaps, segmentBindings }) => ({
        layers: Object.keys(labelmaps).length,
        labels: Object.values(segmentBindings).map(({ labelValue }) => labelValue),
      }))(segmentation.state.getSegmentation('race').representationData.Labelmap),
    });

    it.each(['all', 'none', 'visible'] as const)(
      "'%s' fills only the free voxels, as one step",
      async mode => {
        // Free to edit, hidden in the pane, and locked. Each holds one voxel.
        for (const segmentIndex of [2, 3, 4]) {
          segmentation.addSegment('race', { segmentIndex });
          await segmentation.modifySegment(
            segmentation.get('race').segment(segmentIndex),
            'add',
            ({ mask }) => mask.map((held, i) => (i === segmentIndex ? 1 : held))
          );
        }
        const [, hidden, locked] = [2, 3, 4].map(index => segmentation.get('race').segment(index));
        const view = context.forViewport(pane.viewport as never);
        hidden.display.forViewport(pane.viewport as never).setVisible(false);
        locked.lock();
        const paint = (segmentIndex: number) =>
          view.check('paint', { segmentationId: 'race', segmentIndex });
        expect([paint(3), paint(4)]).toMatchObject([{ reason: 'hidden' }, { reason: 'locked' }]);
        const before = read();
        expect(before).toEqual({
          slices: ['0023400000000000', '0'.repeat(16)],
          layers: 1,
          labels: [1, 2, 3, 4],
        });

        segmentation.setOverwriteMode(mode);
        // As Cornerstone's package does, once its worker is done.
        mockFill.mockImplementationOnce(async ({ mask }, otherSegments) => {
          const taken = otherSegments();
          return mask.map((_, i) => (taken[i] ? 0 : 1));
        });
        expect(await actions.interpolateLabelmap(target)).toBe(true);
        expect(read()).toEqual({ ...before, slices: ['1123411111111111', '1'.repeat(16)] });
        expect(segmentation.getOverwriteMode()).toBe(mode);
        DefaultHistoryMemo.undo();
        expect(read()).toEqual(before);
      }
    );

    it("'visible' still stores after cine moved on, and refuses after a lock", async () => {
      segmentation.setOverwriteMode('visible');
      const stored = await during(() => (pane.shown.dimensionGroupNumber = 2));
      expect(stored).toEqual({ stored: true, filled: 32 });
      expect(await during(() => segment().lock())).toEqual({ stored: false, filled: 32 });
    });
  });
});
