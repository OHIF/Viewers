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

jest.mock('@cornerstonejs/core', () => ({
  cache: { getVolume: jest.fn(), getImage: jest.fn(), isLoaded: jest.fn(() => true) },
  Enums: {
    Events: {
      IMAGE_VOLUME_LOADING_COMPLETED: 'loaded',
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

jest.mock('@cornerstonejs/tools', () => ({
  Enums: {
    Events: {
      ANNOTATION_ADDED: 'annotationAdded',
      ANNOTATIONS_ADDED: 'annotationsAdded',
      ANNOTATION_MODIFIED: 'annotationModified',
      ANNOTATION_REMOVED: 'annotationRemoved',
      ANNOTATION_RENDERED: 'annotationRendered',
    },
  },
  annotation: {
    get: (uid: string) =>
      mockAnnotations.has(uid)
        ? {
            getMeasurements: (options?: { viewport: unknown }) =>
              (options ? mockViewportResults.get(uid) : mockResults.get(uid)) ?? [],
          }
        : undefined,
    state: {
      getAllAnnotations: jest.fn(() => [...mockAnnotations.values()]),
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

function setup({
  segmentations = {},
  showing = { seg: ['vp1', 'vp2'] },
  groups = {},
  active = 'vp2',
  customizations = {},
  displaySets = {},
}: {
  segmentations?: Record<string, Record<string, unknown>>;
  showing?: Record<string, string[]>;
  groups?: Record<string, number>;
  active?: string;
  customizations?: Record<string, unknown>;
  /** Display sets by id; any other id is a display set with a volume id only. */
  displaySets?: Record<string, Record<string, unknown>>;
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
      getDisplaySetByUID: id => displaySets[id] ?? { volumeId: id + '-volume' },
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
      getCornerstoneViewport: (id: string) => ({
        id,
        getViewReference: () => ({ dimensionGroupNumber: groups[id] }),
      }),
    },
  };
  const commandsManager = { runCommand: jest.fn() };
  const emit = (event: string, detail: Record<string, unknown>) =>
    listeners.get(event)?.forEach(callback => callback(detail));
  return {
    services: services as unknown as AppTypes.Services,
    segmentationService,
    commandsManager,
    emit,
    listeners,
  };
}

function labelmap(segments: Record<number, Record<string, unknown>>) {
  return {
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
    // A second measurement of segment 2, in another dimension group.
    bidirectional('b2-group-5', 2);
    const { services, segmentationService, commandsManager, emit } = setup({ segmentations });
    segmentationService.computeSegmentStatistics.mockImplementation(async (_id, index) =>
      index === 1 ? { array: [{ name: 'mean', value: 1, unit: 'HU' }] } : undefined
    );
    setupSegmentStatisticsHandler(services, commandsManager as never);

    emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'seg' });
    await settle();

    // Measured again where the statistics were computed: no pane jumps to it.
    expect(commandsManager.runCommand.mock.calls).toEqual([
      ['updateSegmentBidirectional', { segmentationId: 'seg', segmentIndex: 1, viewportId: 'vp2' }],
    ]);
    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledWith('b2');
    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledWith('b2-group-5');
    expect(mockAnnotations.has('b1')).toBe(true);
    expect(segmentations.seg.segments[2].cachedStats).toEqual({ other: 1 });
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
    const status = { loaded: false, cancelled: false };
    const getImageQuality = jest.fn();

    beforeEach(() => {
      Object.assign(status, { loaded: false, cancelled: false });
      getImageQuality.mockReset().mockReturnValue(8);
      (cache.getVolume as jest.Mock).mockImplementation(volumeId =>
        volumeId === 'pet-volume'
          ? { loadStatus: status, imageIds: ['one', 'two'], getImageQuality }
          : undefined
      );
    });

    it.each(['pixels', 'remount'])(
      'replaces statistics on %s without loading the source again',
      async change => {
        const segmentations = { pet: mask('pet'), ct: mask('ct') };
        const { services, segmentationService, commandsManager, emit } = setup({ segmentations });
        status.loaded = true;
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

      emit(EVENTS.SEGMENTATION_DATA_MODIFIED, { segmentationId: 'pet' });
      await settle();
      // Streaming, then stopped: the job waits for the frames.
      status.cancelled = true;
      complete();
      await settle();
      expect(segmentationService.computeSegmentStatistics).not.toHaveBeenCalled();

      status.cancelled = false;
      status.loaded = true;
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

      emit('invalidate', { displaySetInstanceUID: 'pet', change: 'reload' });
      await settle();
      // The load ends without the second frame.
      status.loaded = true;
      getImageQuality.mockImplementation(index => (index === 1 ? undefined : 8));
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
    (cache.getVolume as jest.Mock).mockReturnValue({ imageIds: [], loadStatus: { loaded: true } });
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
});

describe('setUpSegmentationEventHandlers', () => {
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
