import {
  cache,
  eventTarget,
  getEnabledElements,
  imageLoader,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  setUpSegmentationEventHandlers,
  setupSegmentBidirectionalHandler,
  setupSegmentationModifiedHandler,
  setupSegmentStatisticsHandler,
} from './segmentationHandlers';
import {
  getOutdatedMark,
  isBidirectionalOutdated,
  markOutdated,
  settleOutdated,
} from './outdatedBidirectionals';
import type { SegmentCachedStats } from './updateSegmentationStats';

jest.mock('@cornerstonejs/core', () => ({
  cache: { getVolume: jest.fn(), getImage: jest.fn(), isLoaded: jest.fn(() => true) },
  Enums: {
    Events: {
      IMAGE_VOLUME_LOADING_COMPLETED: 'loaded',
      IMAGE_VOLUME_LOADING_CANCELLED: 'cancelled',
      DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED: 'groupLoaded',
      VIEWPORT_DIMENSION_GROUP_CHANGED: 'paneGroup',
      ELEMENT_ENABLED: 'enabled',
      ELEMENT_DISABLED: 'disabled',
      IMAGE_SPACING_CALIBRATED: 'calibrated',
    },
    ImageQualityStatus: { FULL_RESOLUTION: 8 },
    ViewportType: { VIDEO: 'video' },
  },
  eventTarget: { addEventListener: jest.fn(), removeEventListener: jest.fn() },
  getEnabledElements: jest.fn(() => []),
  imageLoader: { loadAndCacheImage: jest.fn(async () => ({})) },
  metaData: { get: jest.fn() },
  utilities: {
    imageIdToURI: (imageId: string) => imageId.slice(imageId.indexOf(':') + 1),
    isRegularVolumeGrid: jest.fn(() => false),
    // As Cornerstone's, for the volume of a 4D series, wherever the pane draws it.
    getViewportDimensionGroup: (viewport, volume) =>
      volume?.isDynamicVolume?.()
        ? (viewport.getViewState().dimensionGroupNumber ?? volume.dimensionGroupNumber)
        : undefined,
    getImageDimensionGroup: (_imageIds: string[], imageId: string) =>
      imageId.startsWith('group:') ? Number(imageId.slice(6)) : undefined,
    getCalibratedPixelSize: jest.fn(() => [0.5, 0.5]),
    getImageDataMetadata: jest.fn(() => ({
      spacing: [0.5, 0.5, 0.001],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    })),
  },
}));

/** The annotations of the fake Cornerstone store, and the results each one's tool measured. */
const mockAnnotations = new Map<string, Record<string, any>>();
const mockResults = new Map<string, Array<Record<string, unknown>>>();
/** The results measured in one viewport, by annotation. */
const mockViewportResults = new Map<string, Array<Record<string, unknown>>>();
const mockLocked = new Set<string>();

jest.mock('@cornerstonejs/tools', () => ({
  Enums: {
    Events: {
      ANNOTATION_ADDED: 'annotationAdded',
      ANNOTATIONS_ADDED: 'annotationsAdded',
      ANNOTATION_MODIFIED: 'annotationModified',
      ANNOTATION_REMOVED: 'annotationRemoved',
      ANNOTATION_RENDERED: 'annotationRendered',
      ANNOTATION_LOCK_CHANGE: 'annotationLock',
    },
    SegmentationRepresentations: { Labelmap: 'Labelmap', Contour: 'Contour' },
  },
  annotation: {
    get: (uid: string) =>
      mockAnnotations.has(uid)
        ? {
            isLocked: mockLocked.has(uid),
            isReadOnly: false,
            getMeasurements: (options?: { viewport: unknown }) =>
              (options ? mockViewportResults.get(uid) : mockResults.get(uid)) ?? [],
          }
        : undefined,
    state: {
      getAllAnnotations: jest.fn(() => [...mockAnnotations.values()]),
      getAnnotations: jest.fn(({ toolName }) =>
        [...mockAnnotations.values()].filter(({ metadata }) => metadata.toolName === toolName)
      ),
      getAnnotation: jest.fn((uid: string) => mockAnnotations.get(uid)),
      removeAnnotation: jest.fn((uid: string) => mockAnnotations.delete(uid)),
    },
  },
  SegmentBidirectionalTool: { toolName: 'SegmentBidirectional' },
  utilities: {
    // As Cornerstone's, for a pixel spacing and a user calibration.
    getCalibratedLengthUnitsAndScale: ({ calibration, spacing }) => {
      const scale = calibration?.scale ?? 1;
      return {
        scale: scale / spacing[0],
        scaleY: scale / spacing[1],
        areaUnit: calibration?.type ? `mm² ${calibration.type}` : 'mm²',
      };
    },
  },
}));

const EVENTS = {
  SEGMENTATION_DATA_MODIFIED: 'data',
  SEGMENTATION_ADDED: 'added',
  SEGMENTATION_REMOVED: 'removed',
  SEGMENTATION_MODIFIED: 'modified',
};

const readableText = { mean: 'Mean Value', volume: 'Volume' };

const someStats = { array: [{ name: 'mean', value: 3, unit: 'HU' }] };
/** As Cornerstone 6 answers for a segment without a voxel. */
const emptyStats = {
  count: { name: 'count', value: 0, unit: null },
  array: [
    { name: 'mean', value: NaN, unit: 'HU' },
    { name: 'max', value: -Infinity, unit: 'HU' },
    { name: 'count', value: 0, unit: null },
  ],
};

/** A 4D volume of which every group is in. */
const dynamicVolume = {
  imageIds: [],
  loadStatus: { loaded: true },
  isDynamicVolume: () => true,
  isDimensionGroupLoaded: () => true,
};

function setup({
  segmentations = {},
  showing = { seg: ['vp1', 'vp2'] },
  groups = {},
  active = 'vp2',
  customizations = {},
  displaySets = {},
  fusion = false,
}: {
  segmentations?: Record<string, Record<string, unknown>>;
  showing?: Record<string, string[]>;
  groups?: Record<string, number>;
  active?: string;
  customizations?: Record<string, unknown>;
  /** Display sets by id; any other id is a display set with a volume id only. */
  displaySets?: Record<string, Record<string, unknown>>;
  /** The panes draw the series over another one, which their view reference names. */
  fusion?: boolean;
} = {}) {
  for (const [segmentationId, mask] of Object.entries(segmentations)) {
    mask.segmentationId = segmentationId;
  }
  const listeners = new Map<string, Set<(event) => void>>();
  const segmentationService = {
    EVENTS,
    subscribe: jest.fn((event: string, callback: (event) => void) => {
      if (!listeners.has(event)) {
        listeners.set(event, new Set());
      }
      listeners.get(event).add(callback);
      return { unsubscribe: () => listeners.get(event).delete(callback) };
    }),
    getSegmentations: () => Object.values(segmentations),
    getSegmentation: jest.fn((id: string) => segmentations[id]),
    getViewportIdsWithSegmentation: jest.fn((id: string) => showing[id] ?? []),
    computeSegmentStatistics: jest.fn(
      async (..._args: unknown[]): Promise<unknown> => ({
        array: [{ name: 'mean', value: 3, unit: 'HU' }],
      })
    ),
    setSegmentCachedStats: jest.fn((id: string, index: number, cachedStats) => {
      segmentations[id].segments[index].cachedStats = cachedStats;
      return true;
    }),
  };
  const services = {
    segmentationService,
    displaySetService: {
      subscribe: segmentationService.subscribe,
      EVENTS: { DISPLAY_SET_UPDATED: 'invalidate' },
      // Strict, as the real service.
      getDisplaySetByUID: jest.fn((id: string) => {
        if (typeof id !== 'string') {
          throw new Error(`getDisplaySetByUID: must be a string, you passed ${id}`);
        }
        return displaySets[id] ?? { volumeId: id + '-volume' };
      }),
    },
    customizationService: {
      getCustomization: jest.fn(key =>
        key in customizations
          ? customizations[key]
          : key === 'panelSegmentation.readableText'
            ? readableText
            : undefined
      ),
    },
    viewportGridService: { getActiveViewportId: () => active },
    cornerstoneViewportService: {
      EVENTS: { VIEWPORT_DATA_CHANGED: 'viewportData' },
      subscribe: segmentationService.subscribe,
      getCornerstoneViewport: (id: string) => {
        if (!panes.has(id)) {
          panes.set(id, {
            id,
            getViewState: () => ({ dimensionGroupNumber: groups[id] }),
            getViewReference: () => (fusion ? {} : { dimensionGroupNumber: groups[id] }),
          });
        }
        return panes.get(id);
      },
    },
  };
  const commandsManager = { runCommand: jest.fn() };
  const panes = new Map<string, unknown>();
  const emit = (event: string, detail: Record<string, unknown>) =>
    listeners.get(event)?.forEach(callback => callback(detail));
  return {
    services: services as unknown as AppTypes.Services,
    segmentationService,
    commandsManager,
    emit,
    listeners,
    /** Mounts a pane again: another viewport takes its id. */
    remount: (id: string) => panes.delete(id),
  };
}

function labelmap(segments: Record<number, Record<string, unknown>>) {
  return {
    sourceRepresentation: 'Labelmap',
    representationData: { Labelmap: {} },
    segments: Object.fromEntries(
      Object.entries(segments).map(([index, segment]) => [
        index,
        { segmentIndex: Number(index), cachedStats: {}, ...segment },
      ])
    ),
  };
}

/** A segment bidirectional annotation in the fake store, drawn on an image. */
function bidirectional(
  annotationUID: string,
  segmentIndex: number,
  {
    segmentationId = 'seg',
    referencedImageId = 'wadors:cr/1',
    toolName = 'SegmentBidirectional',
  } = {}
) {
  const record = {
    annotationUID,
    metadata: { toolName, segmentationId, segmentIndex, referencedImageId },
    data: { handles: { points: [] }, cachedStats: {} },
  };
  mockAnnotations.set(annotationUID, record);
  return record;
}

async function settle(ms = 1000) {
  jest.advanceTimersByTime(ms);
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
}

/** The listener the handler gave Cornerstone's event target for an event. */
function eventTargetListener(name: string) {
  const call = (eventTarget.addEventListener as jest.Mock).mock.calls.find(
    ([event]) => event === name
  );
  return call?.[1];
}

beforeEach(() => {
  mockAnnotations.clear();
  mockResults.clear();
  mockViewportResults.clear();
  mockLocked.clear();
});

describe('setupSegmentStatisticsHandler', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    (cache.getVolume as jest.Mock).mockReturnValue(undefined);
  });
  afterEach(() => jest.useRealTimers());

  it('computes the native statistics of the edited segments once, in the active pane', async () => {
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations: { seg: labelmap({ 1: {}, 2: {}, 3: {} }) },
    });
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', segmentIndex: 2 });
    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', segmentIndex: 3 });
    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', segmentIndex: 2 });
    await settle();

    expect(segmentationService.computeSegmentStatistics.mock.calls).toEqual([
      ['seg', 2, 'vp2'],
      ['seg', 3, 'vp2'],
    ]);
    expect(segmentationService.setSegmentCachedStats).toHaveBeenCalledWith('seg', 2, {
      namedStats: {
        mean: { name: 'mean', label: 'Mean Value', value: 3, unit: 'HU', order: 0 },
      },
    });
    // No segment has a bidirectional measurement.
    expect(commandsManager.runCommand).not.toHaveBeenCalled();
  });

  it('computes every segment when an edit names none', async () => {
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations: { seg: labelmap({ 1: {}, 2: {} }) },
    });
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', segmentIndex: 2 });
    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg' });
    await settle();

    expect(segmentationService.computeSegmentStatistics.mock.calls.map(call => call[1])).toEqual([
      1, 2,
    ]);
  });

  it.each([
    ['no source', undefined],
    ['a source without a display set', {}],
  ])(
    'measures a mask with %s again after an edit, and lets others hear of it',
    async (_, source) => {
      const cachedStats = { namedStats: { mean: { value: 1 } }, other: 2 };
      const seg = { ...labelmap({ 1: { cachedStats } }), source };
      const { services, commandsManager, emit } = setup({ segmentations: { seg } });
      bidirectional('b1', 1);
      setupSegmentStatisticsHandler(services, commandsManager as never);
      const later = jest.fn();
      services.segmentationService.subscribe(EVENTS.SEGMENTATION_DATA_MODIFIED, later);

      emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', segmentIndex: 1 });
      // The numbers of before the edit go at once.
      expect(seg.segments[1].cachedStats).toEqual({ other: 2 });
      expect(later).toHaveBeenCalledTimes(1);
      // Its shape changed, wherever the mask comes from.
      expect(isBidirectionalOutdated('b1')).toBe(true);

      await settle();
      expect(seg.segments[1].cachedStats).toMatchObject({
        other: 2,
        namedStats: { mean: { value: 3 } },
      });
    }
  );

  it('computes a 4D series in a pane that shows the edited dimension group, and says which', async () => {
    const segmentations = { seg: labelmap({ 1: {} }) };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      groups: { vp1: 3, vp2: 5 },
    });
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, {
      segmentationId: 'seg',
      segmentIndex: 1,
      dimensionGroupNumber: 3,
    });
    await settle();

    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledWith('seg', 1, 'vp1');
    expect(segmentations.seg.segments[1].cachedStats).toEqual(
      expect.objectContaining({ dimensionGroupNumber: 3 })
    );
  });

  it('measures a bidirectional again in place, and drops it with the statistics of an empty segment', async () => {
    const segmentations = {
      seg: labelmap({
        1: { cachedStats: { bidirectional: { annotationUID: 'b1' } } },
        2: { cachedStats: { namedStats: {}, bidirectional: { annotationUID: 'b2' }, other: 1 } },
      }),
    };
    bidirectional('b1', 1);
    bidirectional('b2', 2);
    // A second measurement of segment 2, on another image.
    bidirectional('b2-other', 2);
    const { services, segmentationService, commandsManager, emit } = setup({ segmentations });
    segmentationService.computeSegmentStatistics.mockImplementation(async (_id, index) =>
      index === 1 ? { array: [{ name: 'mean', value: 1, unit: 'HU' }] } : emptyStats
    );
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg' });
    await settle();

    // Measured again where the statistics were computed: no pane jumps to it.
    expect(commandsManager.runCommand.mock.calls).toEqual([
      ['updateSegmentBidirectional', { segmentationId: 'seg', segmentIndex: 1, viewportId: 'vp2' }],
    ]);
    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledWith('b2');
    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledWith('b2-other');
    expect(mockAnnotations.has('b1')).toBe(true);
    expect(segmentations.seg.segments[2].cachedStats).toEqual({ other: 1 });
  });

  it('drops the statistics, and keeps the measurements, of a segment that has nothing to measure in this group', async () => {
    const shown = { annotationUID: 'b1' };
    const segmentations = {
      seg: labelmap({ 1: { cachedStats: { namedStats: {}, bidirectional: shown } } }),
    };
    bidirectional('b1', 1);
    const { services, segmentationService, commandsManager, emit } = setup({ segmentations });
    // As Cornerstone 6 answers for a group in which the mask has no images.
    segmentationService.computeSegmentStatistics.mockResolvedValue(undefined);
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', segmentIndex: 1 });
    await settle();

    expect(mockAnnotations.has('b1')).toBe(true);
    expect(segmentations.seg.segments[1].cachedStats).toEqual({ bidirectional: shown });
    expect(commandsManager.runCommand).not.toHaveBeenCalled();
  });

  it('keeps a locked measurement of an empty segment out of sight, and removes it with its lock', async () => {
    const segmentations = {
      seg: labelmap({ 1: { cachedStats: { bidirectional: { annotationUID: 'b1' } } } }),
    };
    bidirectional('b1', 1);
    mockLocked.add('b1');
    const { services, segmentationService, commandsManager, emit } = setup({ segmentations });
    segmentationService.computeSegmentStatistics.mockResolvedValue(emptyStats);
    setupSegmentStatisticsHandler(services, commandsManager as never);
    const { removeAnnotation } = cornerstoneTools.annotation.state;
    const locksChanged = () => eventTargetListener('annotationLock')({ detail: {} });

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', segmentIndex: 1 });
    await settle();
    // Cornerstone would refuse, and warn the user about something that nobody did.
    expect(removeAnnotation).not.toHaveBeenCalled();
    expect(segmentations.seg.segments[1].cachedStats).toEqual({});

    // Another lock changes: nothing is tried.
    locksChanged();
    await settle();
    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(1);

    mockLocked.delete('b1');
    locksChanged();
    await settle();
    expect(removeAnnotation).toHaveBeenCalledTimes(1);
    expect(mockAnnotations.has('b1')).toBe(false);
  });

  describe('a measurement of an ordinary mask', () => {
    let viewer: ReturnType<typeof setup>;
    const edit = (change: Record<string, unknown> = {}) =>
      viewer.emit(EVENTS.SEGMENTATION_DATA_MODIFIED, {
        segmentationId: 'seg',
        segmentIndex: 1,
        ...change,
      });
    beforeEach(() => {
      bidirectional('b1', 1);
      viewer = setup({ segmentations: { seg: labelmap({ 1: {}, 2: {} }) } });
      setupSegmentStatisticsHandler(viewer.services, viewer.commandsManager as never);
    });

    it.each([
      ['its segment', false, {}],
      ['segments that the change does not name', false, { segmentIndex: undefined }],
      ['its segment, also when it is locked', true, {}],
    ])('is outdated at once by an edit of %s, and looked at once', async (_, locked, change) => {
      if (locked) {
        mockLocked.add('b1');
      }
      edit(change);
      expect(isBidirectionalOutdated('b1')).toBe(true);
      expect(viewer.commandsManager.runCommand).not.toHaveBeenCalled();
      await settle();
      expect(viewer.commandsManager.runCommand).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a change of no voxel', { voxelsUnchanged: true }],
      ['an edit of another segment', { segmentIndex: 2 }],
    ])('is not outdated by %s', async (_, change) => {
      edit(change);
      await settle();
      expect(isBidirectionalOutdated('b1')).toBe(false);
    });

    it('stays outdated when its lock goes, until it is measured again', () => {
      mockLocked.add('b1');
      edit();
      mockLocked.delete('b1');
      eventTargetListener(cornerstoneTools.Enums.Events.ANNOTATION_LOCK_CHANGE)({} as never);
      expect(isBidirectionalOutdated('b1')).toBe(true);
    });
  });

  describe('while a cine moves the pane before the worker answers', () => {
    /** Measures segment 1 in group 1; `during` runs before the worker answers with `stats`. */
    async function measure(
      stats: unknown,
      during: (context: ReturnType<typeof setup>, groups: Record<string, number>) => void,
      { fusion = false } = {}
    ) {
      (cache.getVolume as jest.Mock).mockReturnValue(fusion ? dynamicVolume : undefined);
      const groups = { vp1: 1 };
      const segmentations = { seg: { ...labelmap({ 1: {} }), source: { displaySetId: 'pet4d' } } };
      bidirectional('b-1', 1).metadata['dimensionGroupNumber'] = 1;
      bidirectional('b-2', 1).metadata['dimensionGroupNumber'] = 2;
      const context = setup({
        segmentations,
        groups,
        showing: { seg: ['vp1'] },
        active: 'vp1',
        fusion,
      });
      // A mask with images of its own for each of the two groups.
      segmentations.seg.representationData.Labelmap = {
        referencedImageIds: ['group:1', 'group:2'],
      } as never;
      let answer: (value: unknown) => void;
      context.segmentationService.computeSegmentStatistics.mockImplementationOnce(
        () => new Promise(resolve => (answer = resolve))
      );
      setupSegmentStatisticsHandler(context.services, context.commandsManager as never);
      context.emit(EVENTS.SEGMENTATION_DATA_MODIFIED, {
        segmentationId: 'seg',
        segmentIndex: 1,
        dimensionGroupNumber: 1,
      });
      await settle();
      during(context, groups);
      answer(stats);
      await settle(0);
      return { ...context, cachedStats: segmentations.seg.segments[1].cachedStats };
    }
    const moveOn = (_context: unknown, groups: Record<string, number>) => {
      groups.vp1 = 2;
    };

    it('names the group that was sampled, and draws nothing in the new one', async () => {
      const { cachedStats, commandsManager } = await measure(someStats, moveOn);
      expect(cachedStats).toMatchObject({
        dimensionGroupNumber: 1,
        namedStats: { mean: { value: 3 } },
      });
      expect(commandsManager.runCommand).not.toHaveBeenCalled();
    });

    it('does the same in a pane that draws the 4D series over another one', async () => {
      const moved = await measure(someStats, moveOn, { fusion: true });
      expect(moved.cachedStats).toHaveProperty('dimensionGroupNumber', 1);
      expect(moved.commandsManager.runCommand).not.toHaveBeenCalled();
      const stayed = await measure(someStats, () => undefined, { fusion: true });
      expect(stayed.commandsManager.runCommand).toHaveBeenCalledTimes(1);
    });

    it('takes only the measurement of the sampled group from an empty segment', async () => {
      await measure(emptyStats, moveOn);
      expect([...mockAnnotations.keys()]).toEqual(['b-2']);
    });

    it('updates the measurement in a pane that was mounted again in the same group', async () => {
      const { cachedStats, commandsManager } = await measure(someStats, ({ remount }) =>
        remount('vp1')
      );
      expect(cachedStats).toHaveProperty('dimensionGroupNumber', 1);
      expect(commandsManager.runCommand).toHaveBeenCalledTimes(1);
    });

    it('updates the measurement in a pane that stayed', async () => {
      const { commandsManager } = await measure(someStats, () => undefined);
      expect(commandsManager.runCommand).toHaveBeenCalledTimes(1);
    });
  });

  describe('a measurement of a shape that all dimension groups of a series share', () => {
    const groups: Record<string, number> = {};
    let viewer: ReturnType<typeof setup>;
    let handler: ReturnType<typeof setupSegmentStatisticsHandler>;
    let runCommand: jest.Mock;
    /** The images of the mask: one for each position, unless told otherwise. */
    const start = (
      referencedImageIds = ['pet:1', 'pet:2'],
      isDynamicVolume = true,
      customizations = {}
    ) => {
      (metaData.get as jest.Mock).mockImplementation((_, imageId) => ({
        imagePositionPatient: [0, 0, imageId],
      }));
      const mask = { ...labelmap({ 1: {}, 2: {} }), source: { displaySetId: 'pet' } };
      viewer = setup({
        segmentations: {
          seg: { ...mask, representationData: { Labelmap: { referencedImageIds } } },
        },
        displaySets: { pet: { volumeId: 'pet-volume', isDynamicVolume } },
        groups,
        customizations,
      });
      ({ runCommand } = viewer.commandsManager);
      handler = setupSegmentStatisticsHandler(viewer.services, viewer.commandsManager as never);
    };
    const edit = (change: Record<string, unknown> = { segmentIndex: 1 }) =>
      viewer.emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', ...change });
    /** A pane goes to a group: pinned, or with the series. */
    const show = (group: number, followsVolume = false) => {
      groups.vp1 = group;
      eventTargetListener('paneGroup')({ detail: { followsVolume } });
    };

    beforeEach(() => {
      Object.assign(groups, { vp1: 3, vp2: 3 });
      (cache.getVolume as jest.Mock).mockReturnValue(dynamicVolume);
      Object.assign(bidirectional('in 2', 1).metadata, { dimensionGroupNumber: 2 });
    });
    afterEach(() => {
      handler.unsubscribe();
      (metaData.get as jest.Mock).mockReset();
    });

    it.each([
      ['its segment', { segmentIndex: 1 }],
      ['segments that the change does not name', {}],
    ])('is outdated at once after a change of %s', (_, change) => {
      start();
      edit(change);
      expect(isBidirectionalOutdated('in 2')).toBe(true);
      expect(runCommand).not.toHaveBeenCalled();
    });

    it.each([
      ['a change of the group on display', () => (start(), edit({ voxelsUnchanged: true }))],
      ['a change of another segment', () => (start(), edit({ segmentIndex: 2 }))],
      [
        'a change in another group, where each has a shape',
        () => (start(['group:1']), edit({ segmentIndex: 1, dimensionGroupNumber: 3 })),
      ],
      ['a change after the mode exit', () => (start(), handler.unsubscribe(), edit())],
    ])('is not outdated by %s', (_, change) => {
      change();
      expect(isBidirectionalOutdated('in 2')).toBe(false);
    });

    it('is measured again without statistics where those are turned off', async () => {
      start(undefined, undefined, { 'panelSegmentation.disableUpdateSegmentationStats': true });
      edit();
      expect(isBidirectionalOutdated('in 2')).toBe(true);
      await settle();
      expect(runCommand).toHaveBeenCalledTimes(1);
      // Its own group shows only now.
      show(2);
      await settle();
      expect(runCommand).toHaveBeenCalledTimes(2);
      expect(viewer.segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();
    });

    it('costs a segment without one no metadata, and a series without groups no search of all', () => {
      start();
      edit({ segmentIndex: 2 });
      expect(metaData.get).not.toHaveBeenCalled();
      handler.unsubscribe();

      start(undefined, false);
      (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockClear();
      edit();
      expect(cornerstoneTools.annotation.state.getAllAnnotations).not.toHaveBeenCalled();
      expect(metaData.get).not.toHaveBeenCalled();
    });

    describe('after an edit that no pane showed in its group', () => {
      beforeEach(async () => {
        start();
        edit();
        await settle();
        expect(runCommand).toHaveBeenCalledTimes(1);
        runCommand.mockClear();
      });

      it('is updated once, in the pinned pane that rests there, not while a cine passes', async () => {
        const record = mockAnnotations.get('in 2') as never;
        runCommand.mockImplementation(async () =>
          settleOutdated(record, getOutdatedMark(record), true)
        );
        for (const group of [4, 1, 2, 3, 4, 1, 2]) {
          show(group);
          await settle(100);
        }
        expect(runCommand).not.toHaveBeenCalled();
        await settle();
        expect(runCommand.mock.calls).toEqual([
          [
            'updateSegmentBidirectional',
            { segmentationId: 'seg', segmentIndex: 1, viewportId: 'vp1' },
          ],
        ]);
        show(3);
        show(2);
        await settle();
        expect(runCommand).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['another group shows', () => show(4)],
        ['the pane follows the series, whose change measures the mask again', () => show(2, true)],
        ['it was deleted', () => (mockAnnotations.delete('in 2'), show(2))],
        ['it is locked', () => (mockLocked.add('in 2'), show(2))],
        ['the mode exits', () => (show(2), handler.unsubscribe())],
      ])('is left alone when %s', async (_, change) => {
        change();
        await settle();
        expect(runCommand).not.toHaveBeenCalled();
      });
    });

    it('is outdated by an edit in another group, as that is its shape too', () => {
      start();
      edit({ segmentIndex: 1, dimensionGroupNumber: 3 });
      expect(isBidirectionalOutdated('in 2')).toBe(true);
    });

    describe('of a mask with a shape for each group', () => {
      it.each([
        ['current', false],
        ['outdated', true],
      ])('stays %s when its group shows, which measures the statistics again', async (_, stale) => {
        start(['group:1']);
        if (stale) {
          edit({ segmentIndex: 1, dimensionGroupNumber: 2 });
        }
        Object.assign(groups, { vp1: 2, vp2: 2 });
        edit({ dimensionGroupNumber: 2, dimensionGroupChanged: true });
        expect(isBidirectionalOutdated('in 2')).toBe(stale);
        await settle();
        expect(viewer.segmentationService.computeSegmentStatistics).toHaveBeenCalled();
        expect(isBidirectionalOutdated('in 2')).toBe(stale);
      });

      it('is outdated by an edit of several segments in its group, and that of another is not', () => {
        start(['group:1']);
        Object.assign(bidirectional('in 3', 1).metadata, { dimensionGroupNumber: 3 });
        edit({ dimensionGroupNumber: 2 });
        expect(['in 2', 'in 3'].map(isBidirectionalOutdated)).toEqual([true, false]);
      });

      it('is outdated by an edit in its group', () => {
        start(['group:1']);
        edit({ segmentIndex: 1, dimensionGroupNumber: 2 });
        expect(isBidirectionalOutdated('in 2')).toBe(true);
      });

      it('is compared once when it is locked, in the pinned pane that rests in its group', async () => {
        start(['group:1']);
        mockLocked.add('in 2');
        edit({});
        await settle();
        runCommand.mockClear();
        const record = mockAnnotations.get('in 2') as never;
        runCommand.mockImplementation(async () =>
          settleOutdated(record, getOutdatedMark(record), false)
        );
        for (const group of [4, 2, 3, 2]) {
          show(group);
          await settle();
        }
        expect(runCommand).toHaveBeenCalledTimes(1);
        expect(isBidirectionalOutdated('in 2')).toBe(true);
      });
    });

    it('is compared even when it is locked, and stays outdated on an empty segment', async () => {
      start();
      mockLocked.add('in 2');
      edit();
      await settle();
      expect(runCommand).toHaveBeenCalledTimes(1);
      viewer.segmentationService.computeSegmentStatistics.mockResolvedValue(emptyStats);
      edit();
      await settle();
      expect(isBidirectionalOutdated('in 2')).toBe(true);
    });

    it('is outdated when its segment is gone and only a lock keeps it', () => {
      start();
      mockLocked.add('in 2');
      viewer.segmentationService.getSegmentation('seg').segments = {};
      const orphans = setupSegmentationModifiedHandler(viewer.services);
      viewer.emit(EVENTS.SEGMENTATION_MODIFIED, { segmentationId: 'seg' });
      expect(isBidirectionalOutdated('in 2')).toBe(true);
      orphans.unsubscribe();
    });
  });

  it('measures no bidirectional without a pane that shows the segmentation', async () => {
    const segmentations = { seg: labelmap({ 1: {} }) };
    bidirectional('b1', 1);
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      showing: {},
    });
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', segmentIndex: 1 });
    await settle();

    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledWith('seg', 1, undefined);
    expect(commandsManager.runCommand).not.toHaveBeenCalled();
  });

  it('keeps measuring the other segments when a bidirectional fails', async () => {
    const segmentations = { seg: labelmap({ 1: {}, 2: {} }) };
    bidirectional('b1', 1);
    const { services, segmentationService, commandsManager, emit } = setup({ segmentations });
    commandsManager.runCommand.mockRejectedValueOnce(new Error('worker failed'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg' });
    await settle();

    expect(segmentationService.computeSegmentStatistics.mock.calls.map(call => call[1])).toEqual([
      1, 2,
    ]);
    expect(segmentations.seg.segments[2].cachedStats).toHaveProperty('namedStats.mean.value', 3);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Bidirectional of segment 1'),
      expect.any(Error)
    );
    warn.mockRestore();
  });

  it('computes every segment of a labelmap when it is added, not of contours', async () => {
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations: {
        seg: labelmap({ 1: {}, 2: {} }),
        rt: { representationData: { Contour: {} }, segments: { 1: { segmentIndex: 1 } } },
      },
      showing: { seg: ['vp1'], rt: ['vp1'] },
    });
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_ADDED, { segmentationId: 'seg' });
    emit(EVENTS.SEGMENTATION_ADDED, { segmentationId: 'rt' });
    await settle();

    expect(segmentationService.computeSegmentStatistics.mock.calls).toEqual([
      ['seg', 1, 'vp1'],
      ['seg', 2, 'vp1'],
    ]);
  });

  it('does nothing when the mode turns statistics off', async () => {
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations: { seg: labelmap({ 1: {} }) },
      customizations: { 'panelSegmentation.disableUpdateSegmentationStats': true },
    });
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', segmentIndex: 1 });
    await settle();

    expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();
  });

  describe('a streaming volume', () => {
    const mask = (id: string) => ({
      ...labelmap({
        1: {
          cachedStats: { namedStats: { mean: { value: 1 } }, other: 17, dimensionGroupNumber: 1 },
        },
      }),
      segmentationId: id,
      source: { displaySetId: id },
    });
    // As Cornerstone 6 leaves it: a load with a failed frame ends with both false.
    const status = { loaded: false, loading: true, cancelled: false };
    const getImageQuality = jest.fn();
    // One object, as the cache gives: the load state belongs to the volume, not to its id.
    const petVolume = { loadStatus: status, imageIds: ['one', 'two'], getImageQuality };

    beforeEach(() => {
      Object.assign(status, { loaded: false, loading: true, cancelled: false });
      getImageQuality.mockReset().mockReturnValue(8);
      (cache.getVolume as jest.Mock).mockImplementation(volumeId =>
        volumeId === 'pet-volume' ? petVolume : undefined
      );
    });

    it.each(['pixels', 'remount'])(
      'replaces statistics on %s without loading the source again',
      async change => {
        const segmentations = { pet: mask('pet'), ct: mask('ct') };
        const { services, segmentationService, commandsManager, emit } = setup({ segmentations });
        Object.assign(status, { loaded: true, loading: false });
        const { unsubscribe } = setupSegmentStatisticsHandler(services, commandsManager as never);
        emit('invalidate', { displaySetInstanceUID: 'pet', change });
        expect(segmentations.pet.segments[1].cachedStats).toEqual({ other: 17 });
        await settle();
        expect(segmentationService.computeSegmentStatistics.mock.calls).toEqual([
          ['pet', 1, undefined],
        ]);
        expect(segmentations.pet.segments[1].cachedStats).toHaveProperty(
          'namedStats.mean.value',
          3
        );
        expect(segmentations.ct.segments[1].cachedStats).toHaveProperty('namedStats.mean.value', 1);
        expect(imageLoader.loadAndCacheImage).not.toHaveBeenCalled();
        unsubscribe();
      }
    );

    it('is measured after a reload once every frame is in, and only the reloaded mask', async () => {
      const segmentations = { pet: mask('pet'), ct: mask('ct') };
      const { services, segmentationService, commandsManager, emit } = setup({ segmentations });
      const { unsubscribe } = setupSegmentStatisticsHandler(services, commandsManager as never);
      const complete = () => eventTargetListener('loaded')({ detail: { volumeId: 'pet-volume' } });

      emit('invalidate', { displaySetInstanceUID: 'ct', change: 'metadata' });
      emit('invalidate', { displaySetInstanceUID: 'pet', change: 'reload' });
      // The numbers of the old data go at once.
      expect(segmentations.pet.segments[1].cachedStats).toEqual({ other: 17 });
      expect(segmentations.ct.segments[1].cachedStats).toHaveProperty('namedStats');

      getImageQuality.mockImplementation(index => (index === 1 ? undefined : 8));
      emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'pet' });
      await settle();
      // Streaming, then stopped: the job waits for the frames.
      Object.assign(status, { cancelled: true, loading: false });
      eventTargetListener('cancelled')({ detail: { volumeId: 'pet-volume' } });
      await settle();
      expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();

      getImageQuality.mockReturnValue(8);
      Object.assign(status, { cancelled: false, loaded: true, loading: false });
      complete();
      await settle();
      expect(segmentationService.computeSegmentStatistics.mock.calls).toEqual([
        ['pet', 1, undefined],
      ]);
      expect(segmentations.pet.segments[1].cachedStats).toHaveProperty('namedStats.mean.value', 3);
      // The volume of a volume is no image's: nothing is loaded as images.
      expect(imageLoader.loadAndCacheImage).not.toHaveBeenCalled();
      unsubscribe();
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        'loaded',
        eventTargetListener('loaded')
      );
    });

    it('that finished without a frame ends the wait, with no numbers, until it loads again', async () => {
      const segmentations = { pet: mask('pet') };
      const { services, segmentationService, commandsManager, emit } = setup({ segmentations });
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      setupSegmentStatisticsHandler(services, commandsManager as never);
      const complete = () => eventTargetListener('loaded')({ detail: { volumeId: 'pet-volume' } });

      getImageQuality.mockImplementation(index => (index === 1 ? undefined : 8));
      emit('invalidate', { displaySetInstanceUID: 'pet', change: 'reload' });
      await settle();
      // The load ends without the second frame.
      status.loading = false;
      complete();
      await settle();
      expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();
      expect(segmentations.pet.segments[1].cachedStats).toEqual({ other: 17 });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('pet are not computed'));

      // An edit does not wait for frames that will not come either.
      emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'pet', segmentIndex: 1 });
      await settle();
      expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();

      // A new load with every frame measures it.
      status.loaded = true;
      getImageQuality.mockReturnValue(8);
      complete();
      await settle();
      expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });
  });

  it.each(['reload', 'edit', 'remove', 'exit'])(
    'rejects a worker result superseded by %s',
    async action => {
      const seg = {
        ...labelmap({ 1: {} }),
        segmentationId: 'seg',
        source: { displaySetId: 'pet' },
      };
      const { services, segmentationService, commandsManager, emit } = setup({
        segmentations: { seg },
      });
      (cache.getVolume as jest.Mock).mockReturnValue({
        imageIds: [],
        loadStatus: { loaded: true },
      });
      const { unsubscribe } = setupSegmentStatisticsHandler(services, commandsManager as never);
      let finish: () => void;
      segmentationService.computeSegmentStatistics.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = () => resolve({ array: [{ name: 'mean', value: 7, unit: 'SUV' }] });
          })
      );
      emit(EVENTS.SEGMENTATION_ADDED, { segmentationId: 'seg' });
      await settle();
      if (action === 'reload') {
        emit('invalidate', { displaySetInstanceUID: 'pet', change: 'reload' });
      } else if (action === 'exit') {
        unsubscribe();
      } else {
        emit(action === 'edit' ? EVENTS.SEGMENTATION_DATA_MODIFIED : EVENTS.SEGMENTATION_REMOVED, {
          segmentationId: 'seg',
        });
      }
      finish();
      await settle(0);
      expect(segmentationService.setSegmentCachedStats).not.toHaveBeenCalled();
      if (action === 'edit') {
        await settle();
        expect(seg.segments[1].cachedStats).toHaveProperty('namedStats.mean.value', 3);
      }
    }
  );

  describe('a job of several segments', () => {
    const valueOf = (value: number) => ({ array: [{ name: 'mean', value, unit: 'HU' }] });
    const three = { 1: {}, 2: {}, 3: {} };
    const five = { ...three, 4: {}, 5: {} };
    const many = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, {}]));

    /** Starts to measure the segments; `answer` ends the worker call that runs. */
    async function start(
      segments: Record<number, Record<string, unknown>> = three,
      {
        mask = {},
        ...options
      }: { mask?: Record<string, unknown> } & Omit<
        Parameters<typeof setup>[0],
        'segmentations'
      > = {}
    ) {
      const segmentations = { seg: { ...labelmap(segments), ...mask } };
      const context = setup({ segmentations, ...options });
      const { computeSegmentStatistics, setSegmentCachedStats } = context.segmentationService;
      type Call = { resolve: (value: unknown) => void; reject: (error: Error) => void };
      let running: Call | undefined;
      computeSegmentStatistics.mockImplementation(() => {
        // One worker call at a time.
        expect(running).toBeUndefined();
        return new Promise((resolve, reject) => (running = { resolve, reject }));
      });
      /** The segments that each synchronous round stored. */
      const rounds: number[][] = [];
      const store = setSegmentCachedStats.getMockImplementation();
      let isOpen = false;
      setSegmentCachedStats.mockImplementation((id, index, cachedStats) => {
        if ('namedStats' in cachedStats) {
          if (!isOpen) {
            isOpen = true;
            rounds.push([]);
            void Promise.resolve().then(() => (isOpen = false));
          }
          rounds[rounds.length - 1].push(index);
        }
        return store(id, index, cachedStats);
      });
      const handler = setupSegmentStatisticsHandler(
        context.services,
        context.commandsManager as never
      );
      context.emit(EVENTS.SEGMENTATION_ADDED, { segmentationId: 'seg' });
      await settle();
      const rows = segmentations.seg.segments as Record<
        number,
        { cachedStats?: SegmentCachedStats }
      >;
      const measured = () => computeSegmentStatistics.mock.calls.map(call => call[1] as number);
      return {
        ...context,
        ...handler,
        rows,
        rounds,
        measured,
        isRunning: () => !!running,
        /** The segment that is in the worker, or was last. */
        current: () => measured()[measured().length - 1],
        answer: async (result: unknown) => {
          const call = running;
          running = undefined;
          if (result instanceof Error) {
            call.reject(result);
          } else {
            call.resolve(typeof result === 'number' ? valueOf(result) : result);
          }
          // Until the next call. A round of many segments takes a while before it.
          for (let i = 0; i < 30 && !running; i++) {
            await settle(0);
          }
        },
        /** An edit as Cornerstone tells it: it names the segment when it changed only one. */
        edit: (segmentIndex?: number, detail: Record<string, unknown> = {}) =>
          context.emit(EVENTS.SEGMENTATION_DATA_MODIFIED, {
            segmentationId: 'seg',
            segmentIndex,
            ...detail,
          }),
        values: () =>
          Object.values(rows).map(({ cachedStats }) => cachedStats?.namedStats?.mean?.value),
      };
    }

    it('measures one after the other, and stores all in one synchronous round', async () => {
      const { measured, rounds, answer, values } = await start();
      for (const index of [1, 2, 3]) {
        expect(measured()).toEqual([1, 2, 3].slice(0, index));
        expect(rounds).toEqual([]);
        await answer(index * 10);
      }
      expect(rounds).toEqual([[1, 2, 3]]);
      expect(values()).toEqual([10, 20, 30]);
    });

    it.each([
      [13, [13]],
      [16, [16]],
      [104, [16, 32, 56]],
      [257, [16, 32, 64, 128, 17]],
    ])('stores %i segments in rounds of %j', async (count, sizes) => {
      const { measured, rounds, answer, isRunning, current, values } = await start(many(count));
      while (isRunning()) {
        await answer(current() * 10);
      }
      const all = Array.from({ length: count }, (_, i) => i + 1);
      expect(measured()).toEqual(all);
      expect(rounds.map(round => round.length)).toEqual(sizes);
      expect(rounds.flat()).toEqual(all);
      expect(values()).toEqual(all.map(index => index * 10));
    });

    it('keeps what a segment had when its worker call fails, and stores the others', async () => {
      const before = { namedStats: { mean: { value: 1 } }, other: 2 };
      const { rounds, rows, answer } = await start({ ...three, 2: { cachedStats: before } });
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      await answer(10);
      await answer(new Error('worker failed'));
      await answer(30);
      expect(rounds).toEqual([[1, 3]]);
      expect(rows[2].cachedStats).toBe(before);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Statistics of segment 2'),
        expect.any(Error)
      );
      warn.mockRestore();
    });

    it('adds to what each segment holds when it is stored, not when it was measured', async () => {
      const { rows, answer } = await start({ ...three, 1: { cachedStats: { old: 1 } } });
      await answer(10);
      // Segment 1 is measured. The reader draws its bidirectional while the others are.
      rows[1].cachedStats = { bidirectional: { annotationUID: 'new' } as never };
      await answer(20);
      await answer(30);
      expect(rows[1].cachedStats).toEqual({
        bidirectional: { annotationUID: 'new' },
        namedStats: expect.objectContaining({ mean: expect.objectContaining({ value: 10 }) }),
      });
    });

    it('gives nothing to a segment that went, or that took the number of one that went', async () => {
      const { rounds, rows, answer } = await start({
        1: { segmentUID: 'one' },
        2: { segmentUID: 'two' },
        3: { segmentUID: 'three' },
      });
      bidirectional('b1', 1);
      await answer(emptyStats);
      await answer(20);
      Object.assign(rows, { 1: { ...rows[1], segmentUID: 'another one' } });
      delete rows[2];
      await answer(30);
      expect(rounds).toEqual([[3]]);
      // The segment without a voxel was the one before.
      expect(mockAnnotations.has('b1')).toBe(true);
    });

    describe('with an edit that names one segment', () => {
      it('of those still to measure, keeps the others and measures that one after them', async () => {
        const { measured, rounds, answer, edit, values } = await start(five);
        await answer(10);
        await answer(20);
        await answer(30);
        edit(5);
        await answer(40);
        // The others are there at once. The edit waits, as any edit does.
        expect(values()).toEqual([10, 20, 30, 40, undefined]);
        await settle();
        await answer(55);
        expect(measured()).toEqual([1, 2, 3, 4, 5]);
        expect(rounds).toEqual([[1, 2, 3, 4], [5]]);
        expect(values()).toEqual([10, 20, 30, 40, 55]);
      });

      it('that is measured already, never stores the number of before', async () => {
        const { segmentationService, measured, answer, edit, values } = await start(five);
        bidirectional('b2', 2);
        await answer(10);
        await answer(emptyStats);
        edit(2);
        for (const value of [30, 40, 50]) {
          await answer(value);
        }
        expect(values()).toEqual([10, undefined, 30, 40, 50]);
        // The segment was without voxels before the edit, not after it.
        expect(mockAnnotations.has('b2')).toBe(true);
        await settle();
        await answer(22);
        expect(measured()).toEqual([1, 2, 3, 4, 5, 2]);
        expect(values()).toEqual([10, 22, 30, 40, 50]);
        expect(segmentationService.setSegmentCachedStats).toHaveBeenCalledTimes(5);
      });

      it.each([
        ['an answer', 20],
        ['a failure', new Error('worker failed')],
      ])('that is in the worker, drops %s and measures it again', async (_, result) => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { measured, answer, edit, current, values } = await start();
        await answer(10);
        expect(current()).toBe(2);
        edit(2);
        await answer(result);
        await answer(30);
        expect(values()).toEqual([10, undefined, 30]);
        await settle();
        await answer(22);
        expect(measured()).toEqual([1, 2, 3, 2]);
        expect(values()).toEqual([10, 22, 30]);
        warn.mockRestore();
      });

      it('measures that one next once the edit has rested, and shows it with those measured', async () => {
        const { measured, rounds, answer, edit } = await start(many(10));
        await answer(10);
        edit(8);
        await answer(20);
        expect(measured()).toEqual([1, 2, 3]);
        // The time an edit waits is over while segment 3 is in the worker.
        await settle();
        expect(measured()).toEqual([1, 2, 3]);
        await answer(30);
        await answer(88);
        expect(measured()).toEqual([1, 2, 3, 8, 4]);
        expect(rounds).toEqual([[1, 2, 3, 8]]);
      });

      it.each([
        ['one segment', [2]],
        ['segments in turn', [2, 30, 17]],
      ])('and never rest, of %s, measure and show the others all the same', async (_, edited) => {
        const COUNT = 40;
        const { measured, rounds, answer, edit, isRunning, current, values } = await start(
          many(COUNT)
        );
        let stroke = 0;
        const others = () => measured().filter(index => !edited.includes(index));
        // A stroke in each worker call, on one that is measured, running or still to come, and
        // the time an edit waits is always over before the worker answers.
        for (let calls = 0; calls < 4 * COUNT && others().length < COUNT - edited.length; calls++) {
          edited.forEach(index => edit(index));
          await settle();
          stroke++;
          expect(isRunning()).toBe(true);
          await answer(edited.includes(current()) ? -1 : current() * 10);
        }
        const expected = Array.from({ length: COUNT }, (_, i) => i + 1).filter(
          index => !edited.includes(index)
        );
        // Every second turn is for the others, each of them once.
        expect(others()).toEqual(expected);
        expect(stroke).toBeLessThanOrEqual(2 * COUNT);
        await answer(COUNT * 10);
        expect(rounds.flat()).toEqual(expected);
        // Not one round for each of them.
        expect(rounds.length).toBeLessThanOrEqual(3);
        expect(values()).not.toContain(-1);

        // The strokes rest.
        for (let calls = 0; calls < 2 * edited.length + 2; calls++) {
          await settle();
          if (isRunning()) {
            await answer(7);
          }
        }
        expect(isRunning()).toBe(false);
        expect(edited.map(index => values()[index - 1])).toEqual(edited.map(() => 7));
      });

      it('once rested, is not held up by another one whose edits do not', async () => {
        const { answer, edit, isRunning, current, values } = await start(many(4));
        edit(2);
        edit(3);
        for (let calls = 0; calls < 10 && values()[2] === undefined; calls++) {
          await settle();
          expect(isRunning()).toBe(true);
          edit(2);
          await settle();
          await answer(current() * 10);
        }
        // Segment 4 has its turn after it. Segment 2 is edited again and again.
        expect(values()).toEqual([10, undefined, 30, undefined]);
      });

      it('measures it in the group that the edit changed, and leaves the others theirs', async () => {
        const { segmentationService, rows, answer, edit } = await start(five, {
          groups: { vp1: 3, vp2: 5 },
        });
        await answer(10);
        await answer(20);
        edit(2, { dimensionGroupNumber: 3 });
        await settle();
        for (const value of [30, 22, 40, 50]) {
          await answer(value);
        }
        expect(segmentationService.computeSegmentStatistics.mock.calls).toEqual([
          ['seg', 1, 'vp2'],
          ['seg', 2, 'vp2'],
          ['seg', 3, 'vp2'],
          ['seg', 2, 'vp1'],
          ['seg', 4, 'vp2'],
          ['seg', 5, 'vp2'],
        ]);
        expect([1, 2, 3, 4, 5].map(index => rows[index].cachedStats.dimensionGroupNumber)).toEqual([
          5, 3, 5, 5, 5,
        ]);
      });

      it('sent by a listener of a store, measures it again, and stores the rest of the round', async () => {
        for (const edited of [1, 3]) {
          const { segmentationService, measured, answer, edit, values } = await start();
          const { setSegmentCachedStats } = segmentationService;
          const store = setSegmentCachedStats.getMockImplementation();
          setSegmentCachedStats.mockImplementationOnce((...args) => {
            const stored = store(...args);
            edit(edited);
            return stored;
          });
          await answer(10);
          await answer(20);
          await answer(30);
          // The number of before the edit does not stay, and does not come.
          expect(values()).toEqual(edited === 1 ? [undefined, 20, 30] : [10, 20, undefined]);
          await settle();
          await answer(77);
          expect(measured()).toEqual([1, 2, 3, edited]);
          expect(values()).toEqual(edited === 1 ? [77, 20, 30] : [10, 20, 77]);
        }
      });

      it('ends with the mode, or with the segmentation', async () => {
        for (const isExit of [true, false]) {
          const { emit, unsubscribe, rounds, measured, answer, edit } = await start(five);
          await answer(10);
          edit(3);
          if (isExit) {
            unsubscribe();
          } else {
            emit(EVENTS.SEGMENTATION_REMOVED, { segmentationId: 'seg' });
          }
          await answer(20);
          await settle();
          expect(measured()).toEqual([1, 2]);
          expect(rounds).toEqual([]);
        }
      });
    });

    it('goes on with the others when a lock goes, which changes no voxel', async () => {
      bidirectional('b1', 1);
      mockLocked.add('b1');
      const { measured, answer, edit, values } = await start();
      const locksChanged = () => eventTargetListener('annotationLock')({ detail: {} });
      for (const result of [emptyStats, 20, 30]) {
        await answer(result);
      }
      // The next job, with the lock gone in the middle of it.
      edit();
      await settle();
      await answer(emptyStats);
      await answer(21);
      mockLocked.delete('b1');
      locksChanged();
      await answer(31);
      expect(values()).toEqual([undefined, 21, 31]);
      await settle();
      await answer(emptyStats);
      expect(measured()).toEqual([1, 2, 3, 1, 2, 3, 1]);
      expect(mockAnnotations.has('b1')).toBe(false);
    });

    const video = { v: { imageIds: ['video:1'], viewportType: 'video' } };
    it.each([
      ['an edit that names no segment', undefined, {}, {}, {}],
      ['a change of the group on display', undefined, { voxelsUnchanged: true }, {}, {}],
      ['a named change that left the voxels', 2, { voxelsUnchanged: true }, {}, {}],
      [
        'an edit of contours, which all go into the labelmap made of them',
        2,
        {},
        { sourceRepresentation: 'Contour' },
        {},
      ],
      [
        'an edit of a mask that does not say what it was made of',
        2,
        {},
        { sourceRepresentation: undefined },
        {},
      ],
      [
        'an edit on a video, of which each result can be of another frame',
        2,
        {},
        { source: { displaySetId: 'v' } },
        { displaySets: video },
      ],
    ])('starts again in full after %s', async (_, index, detail, mask, options) => {
      const { rounds, measured, answer, edit, values } = await start(three, { mask, ...options });
      bidirectional('b1', 1);
      await answer(emptyStats);
      await answer(20);
      edit(index, detail);
      await answer(30);
      expect(rounds).toEqual([]);
      expect(mockAnnotations.has('b1')).toBe(true);
      await settle();
      for (const value of [11, 12, 13]) {
        await answer(value);
      }
      expect(measured()).toEqual([1, 2, 3, 1, 2, 3]);
      expect(values()).toEqual([11, 12, 13]);
    });

    it('starts again in full when such a change follows an edit of one segment', async () => {
      const { rounds, measured, answer, edit, values } = await start(five);
      await answer(10);
      edit(1);
      await answer(20);
      edit();
      await answer(30);
      expect(rounds).toEqual([]);
      await settle();
      for (const value of [11, 12, 13, 14, 15]) {
        await answer(value);
      }
      expect(measured()).toEqual([1, 2, 3, 1, 2, 3, 4, 5]);
      expect(rounds).toEqual([[1, 2, 3, 4, 5]]);
      expect(values()).toEqual([11, 12, 13, 14, 15]);
    });

    it('stops at a store whose listener changes more than one segment, and measures all again', async () => {
      const { segmentationService, rounds, measured, answer, edit, values } = await start();
      const { setSegmentCachedStats } = segmentationService;
      const store = setSegmentCachedStats.getMockImplementation();
      setSegmentCachedStats.mockImplementationOnce((...args) => {
        const stored = store(...args);
        edit();
        return stored;
      });
      await answer(10);
      await answer(20);
      await answer(30);
      expect(values()).toEqual([undefined, undefined, undefined]);
      await settle();
      for (const value of [11, 12, 13]) {
        await answer(value);
      }
      expect(measured()).toEqual([1, 2, 3, 1, 2, 3]);
      expect(rounds[rounds.length - 1]).toEqual([1, 2, 3]);
      expect(values()).toEqual([11, 12, 13]);
    });

    describe('with bidirectionals, measured again once the round is stored', () => {
      it.each([
        ['on, measures each one again', {}, [1]],
        ['off, leaves them', { 'panelSegmentation.disableUpdateSegmentationStats': true }, []],
      ])('after a reload with statistics %s', async (_, customizations, expected) => {
        bidirectional('b1', 1);
        const { commandsManager, emit, isRunning, answer } = await start(three, {
          mask: { source: { displaySetId: 'ct' } },
          customizations,
        });
        while (isRunning()) {
          await answer(10);
        }
        expect(commandsManager.runCommand).not.toHaveBeenCalled();
        emit('invalidate', { displaySetInstanceUID: 'ct', change: 'reload' });
        await settle();
        while (isRunning()) {
          await answer(10);
        }
        await settle();
        expect(updated(commandsManager.runCommand)).toEqual(expected);
      });

      it('leaves those alone whose segment did not change', async () => {
        bidirectional('b1', 1);
        const { commandsManager, answer } = await start();
        for (const value of [10, 20, 30]) {
          await answer(value);
        }
        await settle();
        expect(commandsManager.runCommand).not.toHaveBeenCalled();
      });

      it('queues one again whose search was too late, and no other result', async () => {
        const lines = [1, 2].map(index => bidirectional('b' + index, index));
        markOutdated(lines as never);
        const { commandsManager, answer, measured } = await start({ 1: {}, 2: {} });
        // As the command answers when the segmentation changed during the search.
        commandsManager.runCommand.mockResolvedValueOnce(false);
        await answer(10);
        await answer(20);
        expect(updated(commandsManager.runCommand)).toEqual([1, 2]);
        await settle();
        await answer(10);
        await settle();
        expect(updated(commandsManager.runCommand)).toEqual([1, 2, 1]);
        expect(measured()).toEqual([1, 2, 1]);
      });

      const updated = (runCommand: jest.Mock) =>
        runCommand.mock.calls.map(([, { segmentIndex }]) => segmentIndex);

      it.each([
        ['leaves out the one that was edited until its next result', 2, [1, 3, 2]],
        ['leaves out all of them after a change of several', undefined, [1, 1, 2, 3]],
      ])('%s', async (_, edited, expected) => {
        const lines = [1, 2, 3].map(index => bidirectional('b' + index, index));
        markOutdated(lines as never);
        const { commandsManager, rounds, answer, isRunning, edit } = await start();
        const { runCommand } = commandsManager;
        runCommand.mockImplementationOnce(async () => {
          expect(rounds).toEqual([[1, 2, 3]]);
          edit(edited);
        });
        await answer(10);
        await answer(20);
        expect(runCommand).not.toHaveBeenCalled();
        await answer(30);
        await settle();
        while (isRunning()) {
          await answer(5);
        }
        expect(updated(runCommand)).toEqual(expected);
      });
    });
  });

  it('drops pending work when unsubscribed', async () => {
    const { services, segmentationService, commandsManager, emit, listeners } = setup({
      segmentations: { seg: labelmap({ 1: {} }) },
    });
    const { unsubscribe } = setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg', segmentIndex: 1 });
    unsubscribe();
    await settle();

    expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();
    expect([...listeners.values()].every(set => set.size === 0)).toBe(true);
  });
});

describe('setupSegmentStatisticsHandler: planes, calibrations and reloads', () => {
  const calibrations = new Map<string, unknown>();
  let shownElement: HTMLDivElement;
  // A radiograph: one image, measured as a plane.
  const radiograph = {
    volumeId: 'streaming:cr',
    imageIds: ['wadors:cr/1'],
    isReconstructable: false,
  };
  // An ultrasound cine: frames that form no volume.
  const cine = {
    volumeId: 'streaming:us',
    imageIds: ['wadors:us/1', 'wadors:us/2', 'wadors:us/3', 'wadors:us/4', 'wadors:us/5'],
    isReconstructable: false,
  };
  // A CT series: a volume, measured with the spacing of its grid.
  const ct = {
    volumeId: 'streaming:ct',
    imageIds: ['wadors:ct/1', 'wadors:ct/2'],
    isReconstructable: true,
  };
  const pt = {
    volumeId: 'streaming:pt',
    imageIds: ['wadors:pt/1', 'wadors:pt/2'],
    isReconstructable: true,
  };
  // A video display set has one image id, the video, and no volume.
  const video = { imageIds: ['video:us/1'], isReconstructable: false, viewportType: 'video' };
  const displaySets = { cr: radiograph, us: cine, ct, pt, video };
  const nativeStats = {
    mean: { name: 'mean', value: 3, unit: 'HU' },
    count: { name: 'count', value: 100, unit: null },
    volume: { name: 'volume', value: 0.025, unit: 'mm³' },
    center: { name: 'center', value: [1, 1, 0], unit: null },
  };
  const statsOfPlane = () => ({ ...nativeStats, array: Object.values(nativeStats) });
  const measured = (id: string) => ({
    ...labelmap({ 1: { cachedStats: { namedStats: { mean: { value: 1 } }, other: 2 } } }),
    source: { displaySetId: id },
  });
  const calibrate = (element: EventTarget, imageId: string, scale: number) => {
    calibrations.set(imageId, { type: 'User', scale });
    element.dispatchEvent(new CustomEvent('calibrated', { detail: { imageId } }));
  };
  /** Image loads that the test resolves or rejects, by image id. */
  const loads = new Map<string, { resolve: () => void; reject: () => void }>();
  const holdImageLoads = () =>
    (imageLoader.loadAndCacheImage as jest.Mock).mockImplementation(
      (imageId: string) =>
        new Promise<void>((resolve, reject) => loads.set(imageId, { resolve, reject }))
    );

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    calibrations.clear();
    loads.clear();
    (imageLoader.loadAndCacheImage as jest.Mock).mockImplementation(async () => ({}));
    (cache.getVolume as jest.Mock).mockReturnValue(undefined);
    (cache.isLoaded as jest.Mock).mockReturnValue(true);
    (cache.getImage as jest.Mock).mockImplementation(imageId => ({
      imageId,
      rowPixelSpacing: 0.5,
      columnPixelSpacing: 0.5,
    }));
    (metaData.get as jest.Mock).mockImplementation((type, imageId) =>
      type === 'calibratedPixelSpacing' ? calibrations.get(imageId) : undefined
    );
    (utilities.isRegularVolumeGrid as jest.Mock).mockReturnValue(false);
    shownElement = document.createElement('div');
    (getEnabledElements as jest.Mock).mockReturnValue([{ viewport: { element: shownElement } }]);
  });
  afterEach(() => jest.useRealTimers());

  it('gives a plane its area, and measures it again with a calibration of its image', async () => {
    const segmentations = {
      cr: { ...labelmap({ 1: { cachedStats: { other: 2 } } }), source: { displaySetId: 'cr' } },
    };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      showing: { cr: ['vp1'] },
      displaySets,
    });
    segmentationService.computeSegmentStatistics.mockImplementation(async () => statsOfPlane());
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'cr', segmentIndex: 1 });
    await settle();
    // 100 pixels of 0.5 mm by 0.5 mm, where Cornerstone gives a volume of 0.025 mm³.
    expect(segmentations.cr.segments[1].cachedStats).toEqual({
      other: 2,
      namedStats: {
        mean: { name: 'mean', label: 'Mean Value', value: 3, unit: 'HU', order: 0 },
        area: { name: 'area', label: 'Area', value: 25, unit: 'mm²', order: 1 },
      },
    });

    // A calibration line says that a 2 mm line is 4 mm long.
    calibrate(shownElement, 'wadors:cr/1', 0.5);
    expect(segmentations.cr.segments[1].cachedStats).toEqual({ other: 2 });
    await settle();

    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(2);
    expect(segmentations.cr.segments[1].cachedStats).toHaveProperty('namedStats.area', {
      name: 'area',
      label: 'Area',
      value: 100,
      unit: 'mm² User',
      order: 1,
    });
  });

  it('labels the area as readableText names it', async () => {
    const segmentations = { cr: measured('cr') };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      displaySets,
      customizations: {
        'panelSegmentation.readableText': { mean: 'Mean', volume: 'Volume', area: 'Size' },
      },
    });
    segmentationService.computeSegmentStatistics.mockImplementation(async () => statsOfPlane());
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'cr', segmentIndex: 1 });
    await settle();

    expect(segmentations.cr.segments[1].cachedStats).toHaveProperty('namedStats.area', {
      name: 'area',
      label: 'Size',
      value: 25,
      unit: 'mm²',
      order: 2,
    });
    expect(segmentations.cr.segments[1].cachedStats).not.toHaveProperty('namedStats.volume');
  });

  it('keeps the statistics of a volume, and of other series, when one image is calibrated', async () => {
    const segmentations = { ct: measured('ct'), pt: measured('pt'), cr: measured('cr') };
    const { services, segmentationService, commandsManager } = setup({
      segmentations,
      displaySets,
    });
    segmentationService.computeSegmentStatistics.mockImplementation(async () => statsOfPlane());
    setupSegmentStatisticsHandler(services, commandsManager as never);

    // A volume keeps the spacing of its grid.
    calibrate(shownElement, 'wadors:ct/1', 0.5);
    await settle();
    expect(segmentationService.setSegmentCachedStats).not.toHaveBeenCalled();
    expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();

    // The radiograph is measured again; the CT and the PET are not touched.
    calibrate(shownElement, 'wadors:cr/1', 0.5);
    await settle();
    expect(segmentationService.computeSegmentStatistics.mock.calls.map(([id]) => id)).toEqual([
      'cr',
    ]);
    expect(segmentationService.setSegmentCachedStats.mock.calls.every(([id]) => id === 'cr')).toBe(
      true
    );
    expect(segmentations.ct.segments[1].cachedStats).toHaveProperty('namedStats.mean.value', 1);
    expect(segmentations.pt.segments[1].cachedStats).toHaveProperty('namedStats.mean.value', 1);
    expect(segmentations.cr.segments[1].cachedStats).toHaveProperty('namedStats.area.value', 100);
  });

  it('hears the calibrations of the viewports enabled later, until disabled or exit', async () => {
    const segmentations = { cr: measured('cr') };
    const { services, segmentationService, commandsManager } = setup({
      segmentations,
      displaySets,
    });
    segmentationService.computeSegmentStatistics.mockImplementation(async () => statsOfPlane());
    const { unsubscribe } = setupSegmentStatisticsHandler(services, commandsManager as never);
    const later = document.createElement('div');
    eventTargetListener('enabled')({ detail: { element: later } });

    calibrate(later, 'wadors:cr/1', 0.5);
    await settle();
    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(1);

    eventTargetListener('disabled')({ detail: { element: later } });
    calibrate(later, 'wadors:cr/1', 0.25);
    await settle();
    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(1);

    unsubscribe();
    const stored = segmentationService.setSegmentCachedStats.mock.calls.length;
    calibrate(shownElement, 'wadors:cr/1', 0.25);
    await settle();
    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(1);
    expect(segmentationService.setSegmentCachedStats).toHaveBeenCalledTimes(stored);
    expect(segmentations.cr.segments[1].cachedStats).toHaveProperty('namedStats.area.value', 100);
    for (const event of ['loaded', 'enabled', 'disabled']) {
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        event,
        eventTargetListener(event)
      );
    }
  });

  it('drops a result that a calibration made while the worker ran', async () => {
    const segmentations = { cr: { ...labelmap({ 1: {} }), source: { displaySetId: 'cr' } } };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      displaySets,
    });
    let finish: () => void;
    segmentationService.computeSegmentStatistics
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = () => resolve(statsOfPlane());
          })
      )
      .mockImplementation(async () => statsOfPlane());
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_ADDED, { segmentationId: 'cr' });
    await settle();
    calibrate(shownElement, 'wadors:cr/1', 0.5);
    // The worker read the old calibration.
    finish();
    await settle(0);
    expect(segmentationService.setSegmentCachedStats).not.toHaveBeenCalled();

    await settle();
    expect(segmentationService.setSegmentCachedStats).toHaveBeenCalledTimes(1);
    expect(segmentations.cr.segments[1].cachedStats).toHaveProperty('namedStats.area.value', 100);
  });

  it('gives no area when the images of a plane differ in calibration', async () => {
    const segmentations = { us: measured('us') };
    const { services, segmentationService, commandsManager } = setup({
      segmentations,
      displaySets,
    });
    segmentationService.computeSegmentStatistics.mockImplementation(async () => statsOfPlane());
    setupSegmentStatisticsHandler(services, commandsManager as never);

    calibrate(shownElement, 'wadors:us/2', 0.5);
    await settle();

    // Measured again: no area fits both frames, and no volume stands in for it.
    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(1);
    expect(segmentations.us.segments[1].cachedStats).toEqual({
      other: 2,
      namedStats: { mean: { name: 'mean', label: 'Mean Value', value: 3, unit: 'HU', order: 0 } },
    });
  });

  it('keeps the statistics Cornerstone gives a video, whose frames are never cached', async () => {
    const segmentations = { us: { ...labelmap({ 1: {} }), source: { displaySetId: 'video' } } };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      displaySets,
    });
    segmentationService.computeSegmentStatistics.mockImplementation(async () => statsOfPlane());
    (cache.isLoaded as jest.Mock).mockReturnValue(false);
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'us', segmentIndex: 1 });
    await settle();

    expect(segmentations.us.segments[1].cachedStats).toHaveProperty(
      'namedStats.volume.value',
      0.025
    );
    expect(segmentations.us.segments[1].cachedStats).not.toHaveProperty('namedStats.area');
  });

  it('loads the images of a reloaded plane again itself, then measures it once', async () => {
    const segmentations = { us: measured('us') };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      displaySets,
    });
    segmentationService.computeSegmentStatistics.mockImplementation(async () => statsOfPlane());
    setupSegmentStatisticsHandler(services, commandsManager as never);
    holdImageLoads();

    emit('invalidate', { displaySetInstanceUID: 'us', change: 'reload' });
    expect(segmentations.us.segments[1].cachedStats).toEqual({ other: 2 });
    // An edit while the source reloads waits for it as well.
    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'us', segmentIndex: 1 });
    await settle();
    // A pane loads only the frames near the one it shows; the statistics read them all, a few
    // at a time.
    expect([...loads.keys()]).toEqual(['wadors:us/1', 'wadors:us/2', 'wadors:us/3', 'wadors:us/4']);
    expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();

    for (const imageId of cine.imageIds.slice(0, 4)) {
      loads.get(imageId).resolve();
      await settle(0);
    }
    expect(loads.has('wadors:us/5')).toBe(true);
    await settle();
    expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();

    loads.get('wadors:us/5').resolve();
    await settle(0);
    await settle();
    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(1);
    expect(imageLoader.loadAndCacheImage).toHaveBeenCalledTimes(5);
    expect(segmentations.us.segments[1].cachedStats).toHaveProperty('namedStats.mean.value', 3);
  });

  it('gives up a reload whose image fails, with no numbers, and measures the next edit', async () => {
    const segmentations = { cr: measured('cr') };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      displaySets,
    });
    segmentationService.computeSegmentStatistics.mockImplementation(async () => statsOfPlane());
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    setupSegmentStatisticsHandler(services, commandsManager as never);
    holdImageLoads();

    emit('invalidate', { displaySetInstanceUID: 'cr', change: 'reload' });
    await settle();
    loads.get('wadors:cr/1').reject();
    await settle(0);
    await settle();

    expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();
    expect(segmentations.cr.segments[1].cachedStats).toEqual({ other: 2 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cr are not computed'));

    // The job is over: the next edit is measured with what the cache holds.
    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'cr', segmentIndex: 1 });
    await settle();
    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('loads the images of a newer reload again, and drops the older loads', async () => {
    const segmentations = { cr: measured('cr') };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      displaySets,
    });
    segmentationService.computeSegmentStatistics.mockImplementation(async () => statsOfPlane());
    setupSegmentStatisticsHandler(services, commandsManager as never);
    holdImageLoads();

    emit('invalidate', { displaySetInstanceUID: 'cr', change: 'reload' });
    await settle();
    const first = loads.get('wadors:cr/1');
    emit('invalidate', { displaySetInstanceUID: 'cr', change: 'reload' });
    await settle();
    expect(imageLoader.loadAndCacheImage).toHaveBeenCalledTimes(2);

    // The image of the first reload is of the old data: it measures nothing.
    first.resolve();
    await settle(0);
    await settle();
    expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();

    loads.get('wadors:cr/1').resolve();
    await settle(0);
    await settle();
    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(1);
  });

  it('measures a reloaded video from its viewport, with no image to load', async () => {
    const segmentations = { us: measured('video') };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      displaySets,
    });
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit('invalidate', { displaySetInstanceUID: 'video', change: 'reload' });
    await settle();

    expect(imageLoader.loadAndCacheImage).not.toHaveBeenCalled();
    expect(segmentationService.computeSegmentStatistics).toHaveBeenCalledTimes(1);
  });

  it('measures each segment of a reloaded 4D series in the dimension group it described', async () => {
    const segmentations = {
      seg: {
        ...labelmap({
          1: { cachedStats: { namedStats: {}, dimensionGroupNumber: 3 } },
          2: { cachedStats: { namedStats: {}, dimensionGroupNumber: 5 } },
        }),
        source: { displaySetId: 'pet4d' },
      },
    };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      groups: { vp1: 3, vp2: 5 },
    });
    (cache.getVolume as jest.Mock).mockReturnValue(dynamicVolume);
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit('invalidate', { displaySetInstanceUID: 'pet4d', change: 'reload' });
    await settle();

    expect(segmentationService.computeSegmentStatistics.mock.calls).toEqual([
      ['seg', 1, 'vp1'],
      ['seg', 2, 'vp2'],
    ]);
    expect(segmentations.seg.segments[1].cachedStats).toHaveProperty('dimensionGroupNumber', 3);
    expect(segmentations.seg.segments[2].cachedStats).toHaveProperty('dimensionGroupNumber', 5);
  });

  it('measures edits in two dimension groups each in its own group', async () => {
    const segmentations = { seg: labelmap({ 1: {}, 2: {} }) };
    const { services, segmentationService, commandsManager, emit } = setup({
      segmentations,
      groups: { vp1: 3, vp2: 5 },
    });
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, {
      segmentationId: 'seg',
      segmentIndex: 1,
      dimensionGroupNumber: 3,
    });
    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, {
      segmentationId: 'seg',
      segmentIndex: 2,
      dimensionGroupNumber: 5,
    });
    await settle();

    expect(segmentationService.computeSegmentStatistics.mock.calls).toEqual([
      ['seg', 1, 'vp1'],
      ['seg', 2, 'vp2'],
    ]);
  });
});

describe('setupSegmentBidirectionalHandler', () => {
  let element: HTMLDivElement;
  const statsOf = (segmentations, index = 1) => segmentations.seg.segments[index].cachedStats;
  const added = (record: unknown) =>
    eventTargetListener('annotationAdded')({ detail: { annotation: record } });
  const modified = (record: unknown) =>
    eventTargetListener('annotationModified')({ detail: { annotation: record } });
  const removed = (record: unknown) =>
    eventTargetListener('annotationRemoved')({ detail: { annotation: record } });
  const rendered = () => element.dispatchEvent(new CustomEvent('annotationRendered'));

  beforeEach(() => {
    jest.clearAllMocks();
    element = document.createElement('div');
    (getEnabledElements as jest.Mock).mockReturnValue([{ viewport: { element } }]);
  });

  it('shows a new annotation once a pane has measured it, in the unit it measured', () => {
    const segmentations = { seg: labelmap({ 1: { cachedStats: { namedStats: {} } } }) };
    const { services } = setup({ segmentations });
    setupSegmentBidirectionalHandler(services);

    const record = bidirectional('b1', 1);
    added(record);
    // Not drawn yet: no values.
    expect(statsOf(segmentations)).toEqual({ namedStats: {} });

    mockResults.set('b1', [
      { toolName: 'SegmentBidirectional', length: 40, width: 18, unit: 'mm User' },
    ]);
    rendered();
    expect(statsOf(segmentations)).toEqual({
      namedStats: {},
      bidirectional: {
        annotationUID: 'b1',
        value: { maxMajor: 40, maxMinor: 18 },
        unit: 'mm User',
      },
    });

    // Drawing it again changes nothing.
    rendered();
    expect(services.segmentationService.setSegmentCachedStats).toHaveBeenCalledTimes(1);
  });

  it('shows no old values after a calibration, then the calibrated ones', () => {
    const segmentations = {
      seg: labelmap({
        1: {
          cachedStats: {
            namedStats: {},
            bidirectional: {
              annotationUID: 'b1',
              value: { maxMajor: 20, maxMinor: 9 },
              unit: 'mm',
            },
          },
        },
      }),
    };
    const { services } = setup({ segmentations });
    setupSegmentBidirectionalHandler(services);
    const record = bidirectional('b1', 1);
    // Another image's annotation keeps its values.
    bidirectional('b2', 2, { referencedImageId: 'wadors:cr/2' });

    element.dispatchEvent(new CustomEvent('calibrated', { detail: { imageId: 'wadors:cr/1' } }));
    expect(statsOf(segmentations)).toEqual({ namedStats: {} });

    // The tool measures it again with the calibration.
    mockResults.set('b1', [{ length: 40, width: 18, unit: 'mm User' }]);
    modified(record);
    expect(statsOf(segmentations)).toHaveProperty('bidirectional', {
      annotationUID: 'b1',
      value: { maxMajor: 40, maxMinor: 18 },
      unit: 'mm User',
    });
  });

  it('shows no values while the handles wait to be measured, and the new ones after', () => {
    const segmentations = {
      seg: labelmap({
        1: {
          cachedStats: {
            bidirectional: {
              annotationUID: 'b1',
              value: { maxMajor: 20, maxMinor: 9 },
              unit: 'mm',
            },
          },
        },
      }),
    };
    const { services } = setup({ segmentations });
    setupSegmentBidirectionalHandler(services);
    const record = bidirectional('b1', 1);

    // New axes, on a slice no pane shows.
    modified(record);
    expect(statsOf(segmentations)).toEqual({});
    rendered();
    expect(statsOf(segmentations)).toEqual({});

    // A pane shows that slice.
    mockResults.set('b1', [{ length: 25, width: 10, unit: 'mm' }]);
    rendered();
    expect(statsOf(segmentations)).toHaveProperty('bidirectional.value', {
      maxMajor: 25,
      maxMinor: 10,
    });
  });

  it('shows the measurement of the active pane when panes measure differently', () => {
    const segmentations = { seg: labelmap({ 1: {} }) };
    const { services } = setup({ segmentations });
    setupSegmentBidirectionalHandler(services);
    const record = bidirectional('b1', 1);
    mockResults.set('b1', [
      { length: 20, width: 9, unit: 'mm' },
      { length: 40, width: 18, unit: 'mm User' },
    ]);
    mockViewportResults.set('b1', [{ length: 40, width: 18, unit: 'mm User' }]);

    modified(record);

    expect(statsOf(segmentations)).toHaveProperty('bidirectional.unit', 'mm User');
  });

  it('loses the values with the annotation, and keeps those of another one', () => {
    const shown = { annotationUID: 'b1', value: { maxMajor: 20, maxMinor: 9 }, unit: 'mm' };
    const segmentations = { seg: labelmap({ 1: { cachedStats: { bidirectional: shown } } }) };
    const { services } = setup({ segmentations });
    setupSegmentBidirectionalHandler(services);
    const other = bidirectional('b-other', 1);
    const record = bidirectional('b1', 1);

    removed(other);
    expect(statsOf(segmentations)).toEqual({ bidirectional: shown });
    removed(record);
    expect(statsOf(segmentations)).toEqual({});
  });

  it('leaves other annotations, and segments that are gone, alone', () => {
    const segmentations = { seg: labelmap({ 1: {} }) };
    const { services } = setup({ segmentations });
    setupSegmentBidirectionalHandler(services);
    const length = bidirectional('length', 1, { toolName: 'Length' });
    const orphan = bidirectional('orphan', 7);
    mockResults.set('length', [{ length: 4, width: 2, unit: 'mm' }]);
    mockResults.set('orphan', [{ length: 4, width: 2, unit: 'mm' }]);

    modified(length);
    modified(orphan);
    rendered();

    expect(services.segmentationService.setSegmentCachedStats).not.toHaveBeenCalled();
  });

  it('stops listening on unsubscribe', () => {
    const segmentations = { seg: labelmap({ 1: {} }) };
    const { services } = setup({ segmentations });
    const { unsubscribe } = setupSegmentBidirectionalHandler(services);
    bidirectional('b1', 1);
    added(mockAnnotations.get('b1'));
    unsubscribe();

    mockResults.set('b1', [{ length: 4, width: 2, unit: 'mm' }]);
    rendered();

    expect(services.segmentationService.setSegmentCachedStats).not.toHaveBeenCalled();
    for (const event of [
      'annotationAdded',
      'annotationsAdded',
      'annotationModified',
      'annotationRemoved',
    ]) {
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        event,
        eventTargetListener(event)
      );
    }
  });
});

describe('setupSegmentationModifiedHandler', () => {
  beforeEach(() => jest.clearAllMocks());

  it('removes the bidirectional measurement of a segment that is gone', () => {
    const { services, emit } = setup({ segmentations: { seg: labelmap({ 1: {} }) } });
    bidirectional('keep', 1);
    bidirectional('gone', 2);
    bidirectional('other', 2, { toolName: 'Length' });
    setupSegmentationModifiedHandler(services);

    emit(EVENTS.SEGMENTATION_MODIFIED, { segmentationId: 'seg' });

    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledTimes(1);
    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledWith('gone');
  });

  it('leaves a locked one alone, however often the segmentation changes, until its lock goes', () => {
    const { services, emit } = setup({ segmentations: { seg: labelmap({ 1: {} }) } });
    bidirectional('gone', 2);
    mockLocked.add('gone');
    const { unsubscribe } = setupSegmentationModifiedHandler(services);
    const { removeAnnotation } = cornerstoneTools.annotation.state;

    emit(EVENTS.SEGMENTATION_MODIFIED, { segmentationId: 'seg' });
    emit(EVENTS.SEGMENTATION_MODIFIED, { segmentationId: 'seg' });
    expect(removeAnnotation).not.toHaveBeenCalled();

    mockLocked.delete('gone');
    eventTargetListener('annotationLock')({ detail: { removed: ['gone'] } });
    expect(removeAnnotation).toHaveBeenCalledWith('gone');
    unsubscribe();
    expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
      'annotationLock',
      eventTargetListener('annotationLock')
    );
  });
});

describe('setUpSegmentationEventHandlers', () => {
  it('keeps a locked measurement of a mask without a source, and lets others hear of the change', () => {
    const { services, commandsManager, emit } = setup({
      segmentations: { seg: labelmap({ 1: {} }) },
    });
    bidirectional('gone', 2);
    mockLocked.add('gone');
    const { unsubscriptions } = setUpSegmentationEventHandlers({
      servicesManager: { services } as never,
      commandsManager: commandsManager as never,
    });
    const later = jest.fn();
    services.segmentationService.subscribe(EVENTS.SEGMENTATION_MODIFIED, later);

    emit(EVENTS.SEGMENTATION_MODIFIED, { segmentationId: 'seg' });
    expect(later).toHaveBeenCalledTimes(1);
    expect(mockAnnotations.has('gone')).toBe(true);
    expect(isBidirectionalOutdated('gone')).toBe(false);
    unsubscriptions.forEach(unsubscribe => unsubscribe());
  });

  it('returns the unsubscriptions of every handler', () => {
    const { services, commandsManager, listeners } = setup();
    const { unsubscriptions } = setUpSegmentationEventHandlers({
      servicesManager: { services } as never,
      commandsManager: commandsManager as never,
    });

    expect(unsubscriptions).toHaveLength(3);
    unsubscriptions.forEach(unsubscribe => unsubscribe());
    expect([...listeners.values()].every(set => set.size === 0)).toBe(true);
  });
});
