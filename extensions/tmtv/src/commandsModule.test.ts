import { cache, metaData } from '@cornerstonejs/core';
import { utilities } from '@cornerstonejs/tools';
import commandsModule from './commandsModule';

jest.mock('@ohif/core', () => ({ classes: { MetadataProvider: {} } }));
jest.mock('@cornerstonejs/core', () => ({
  cache: { getVolume: jest.fn(), getImage: jest.fn() },
  Enums: { ImageQualityStatus: { FULL_RESOLUTION: 8 } },
  metaData: { get: jest.fn() },
  utilities: {
    getViewportVolume: jest.fn((_viewport, volume) => volume),
    getViewportDimensionGroup: jest.fn(() => 2),
    isPTPrescaledWithSUV: image => !!image.preScale?.scalingParameters?.suvbw,
  },
}));
// The load state is the real one; the extension around it needs a viewer.
jest.mock('@ohif/extension-cornerstone', () => ({
  utils: jest.requireActual('../../cornerstone/src/utils/volumeLoadState'),
}));
jest.mock('@cornerstonejs/tools', () => ({
  annotation: {
    selection: {
      getAnnotationsSelectedByToolName: name => (name === 'RectangleROIThreshold' ? ['roi'] : []),
    },
    state: { getAnnotation: () => ({ annotationUID: 'roi' }) },
  },
  utilities: {
    rectangleROITool: {
      getBoundsIJKFromRectangleAnnotations: () => [
        [0, 1],
        [0, 1],
        [0, 1],
      ],
    },
    segmentation: { rectangleROIThresholdVolumeByRange: jest.fn() },
  },
}));
jest.mock('./utils/dicomRTAnnotationExport/RTStructureSet', () => jest.fn());

const apply = utilities.segmentation.rectangleROIThresholdVolumeByRange;
const standard = {
  strategy: 'range' as const,
  ctLower: -500,
  ctUpper: 500,
  ptLower: 2.5,
  ptUpper: 100,
};
/** A streaming volume of three images, of which those of `loaded` are in. */
const streaming = (loadStatus: Record<string, boolean>, loaded: number[]) => ({
  loadStatus,
  imageIds: ['0', '1', '2'],
  getImageQuality: (index: number) => (loaded.includes(index) ? 8 : undefined),
});
/** A 4D volume of two groups of three slices, of which group 2 shows. */
const dynamic = (slices: { 1: string[]; 2: string[] }, loaded: string[], loading = true) => {
  const imageIds = [...slices[1], ...slices[2]].filter(Boolean);
  return {
    loadStatus: { loading },
    imageIds,
    dimensions: [2, 2, 3],
    isDynamicVolume: () => true,
    getDimensionGroupSliceImageIds: (group: 1 | 2) => slices[group],
    isDimensionGroupLoaded: (group: 1 | 2) =>
      slices[group].filter(Boolean).every(imageId => loaded.includes(imageId)),
    getImageQuality: (index: number) => (loaded.includes(imageIds[index]) ? 8 : undefined),
  };
};

function setup({
  canEdit = true,
  suv = true,
  mounted = true,
  pixels = [0, 8, 10, 2],
  ptLoad = {},
  ctLoad = {},
} = {}) {
  const pt = {
    ...ptLoad,
    scaling: suv ? { PT: { suvbw: 0.004 } } : undefined,
    voxelManager: { forEach: callback => pixels.forEach(value => callback({ value })) },
  };
  const ct = { ...ctLoad };
  const mask = {};
  const checkAccess = jest.fn(() => ({ allowed: canEdit }));
  const notify = jest.fn();
  (cache.getVolume as jest.Mock).mockImplementation(id => (id === 'PT' ? pt : ct));
  const services = {
    viewportGridService: {
      getActiveViewportId: () => 'active',
      getLayoutState: () => ({
        viewports: new Map([
          ['active', { content: { source: 'PT', layers: [{ displaySetId: 'CT' }] } }],
        ]),
      }),
    },
    displaySetService: {
      getDisplaySetByUID: id => ({ Modality: id, displaySetInstanceUID: id, volumeId: id }),
    },
    cornerstoneViewportService: {
      getCornerstoneViewport: () => (mounted ? { id: 'active' } : null),
    },
    segmentationService: {
      checkAccess,
      getLabelmapVolume: () => mask,
      getSegmentation: () => ({ source: { displaySetId: 'PT' } }),
    },
    uiNotificationService: { show: notify },
  };
  const { actions } = commandsModule({ servicesManager: { services } } as never);
  const run = (overrides = {}) =>
    actions.thresholdSegmentationByRectangleROITool({
      config: { ...standard, ...overrides },
      segmentationId: 'mask',
      segmentIndex: 2,
    });
  return { run, checkAccess, notify, pt, ct, mask };
}
beforeEach(() => {
  jest.clearAllMocks();
  (cache.getImage as jest.Mock).mockReturnValue(undefined);
});

describe('a source whose voxels are not all in, which read as zeros', () => {
  const loading = { loading: true };
  const ended = { loading: false };
  const cancelled = { loading: false, cancelled: true };
  it.each([
    ['PET that loads', { ptLoad: streaming(loading, [0, 1]) }, 'The PET has not finished loading'],
    ['PET that never started', { ptLoad: streaming(ended, []) }, 'The PET has not finished'],
    ['PET with a failed image', { ptLoad: streaming(ended, [0, 2]) }, 'PET are not loaded. Select'],
    ['PET whose load stopped', { ptLoad: streaming(cancelled, [0]) }, 'its load was stopped'],
  ])('refuses a %s once, for a range and for a fraction, and leaves the mask', (_, load, text) => {
    for (const overrides of [{}, { strategy: 'roi_stat', weight: 0.41 }]) {
      const { run, notify } = setup(load);
      run(overrides);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining(text) })
      );
      // The panes offer Retry only for images that a load ended without.
      expect(notify.mock.calls[0][0].message.includes('Retry')).toBe(text.endsWith('Select'));
    }
    expect(apply).not.toHaveBeenCalled();
  });

  it.each([
    ['CT that loads', { ctLoad: streaming(loading, [1]) }, 'The CT has not finished loading'],
    ['CT with a failed image', { ctLoad: streaming(ended, [1]) }, 'CT are not loaded. Select'],
  ])(
    'refuses a %s for a range only: a fraction of the PET maximum does not read it',
    (_, load, text) => {
      const ranged = setup(load);
      ranged.run();
      expect(ranged.notify).toHaveBeenCalledTimes(1);
      expect(ranged.notify).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining(text) })
      );
      expect(ranged.notify.mock.calls[0][0].message.includes('Retry')).toBe(
        text.endsWith('Select')
      );
      expect(apply).not.toHaveBeenCalled();

      const { run, notify } = setup(load);
      run({ strategy: 'roi_stat', weight: 0.41 });
      expect(notify).not.toHaveBeenCalled();
      expect(apply).toHaveBeenCalledTimes(1);
    }
  );

  it('tells it again for each click, in one message on the screen', () => {
    const { run, notify } = setup({ ctLoad: streaming(ended, [1]) });
    run();
    run();
    const [first, second] = notify.mock.calls.map(([notification]) => notification);
    expect(second).toEqual(first);
    // Without the last, an error that was told in the last 30 s stays hidden.
    expect(first).toMatchObject({ id: expect.any(String), type: 'error', allowDuplicates: true });
  });

  it('takes both once every image is in', () => {
    const load = streaming({ loaded: true, loading: false }, [0, 1, 2]);
    setup({ ptLoad: load, ctLoad: load }).run();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('needs only the group on display of a 4D PET', () => {
    const slices = { 1: ['1a', '1b', '1c'], 2: ['2a', '2b', '2c'] } as { 1: string[]; 2: string[] };
    setup({ ptLoad: dynamic(slices, ['2a', '2b', '2c', '1a']) }).run();
    expect(apply).toHaveBeenCalledTimes(1);
    const { run, notify } = setup({ ptLoad: dynamic(slices, ['1a', '1b', '1c', '2a']) });
    run();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('refuses a group without an image of a slice of the ROI, and takes one that misses another slice', () => {
    // The ROI spans the slices 0 and 1. The loader leaves a hole for a missing slice.
    const without = (slice: number) => {
      const slices = new Array<string>(3);
      [0, 1, 2].filter(k => k !== slice).forEach(k => (slices[k] = `2-${k}`));
      return dynamic({ 1: ['1a', '1b', '1c'], 2: slices }, slices.filter(Boolean));
    };
    const { run, notify } = setup({ ptLoad: without(1) });
    run();
    expect(apply).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('no image of a slice') })
    );
    setup({ ptLoad: without(2) }).run();
    expect(apply).toHaveBeenCalledTimes(1);
  });
});

it('refuses a PET whose images are on different scales, with the way out', () => {
  const factors = { '0': 0.004 };
  (cache.getImage as jest.Mock).mockImplementation(imageId => ({
    preScale: { scalingParameters: { suvbw: factors[imageId] } },
  }));
  (metaData.get as jest.Mock).mockReturnValue({ suvbw: 0.004 });
  const ptLoad = streaming({ loaded: true, loading: false }, [0, 1, 2]);
  for (const overrides of [
    { ptUnit: 'SUV' as const },
    { ptUnit: 'native' as const },
    { strategy: 'roi_stat', weight: 0.41 },
  ]) {
    const { run, notify } = setup({ suv: false, ptLoad });
    run(overrides);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Reload Data') })
    );
  }
  expect(apply).not.toHaveBeenCalled();
  (metaData.get as jest.Mock).mockReset();
});

it('checks the exact segment in the issuing pane before changing any voxels', () => {
  const { run, checkAccess, notify } = setup({ canEdit: false });
  run();
  expect(checkAccess).toHaveBeenCalledWith(
    'edit',
    { segmentationId: 'mask', segmentIndex: 2 },
    'active'
  );
  expect(apply).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalled();
});

it('never applies a threshold from a pane that has been unmounted', () => {
  const { run, notify } = setup({ mounted: false });
  run();
  expect(notify).toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
});

it.each([
  { ptLower: '' },
  { ptLower: ' ' },
  { ptUpper: 'bad' },
  { ctLower: 'Infinity' },
  { ptLower: 101 },
  { ctUpper: -600 },
  { strategy: 'roi_stat', weight: '' },
  { strategy: 'roi_stat', weight: '1.1' },
])('refuses an invalid range or fraction %j before it can overwrite a segmentation', overrides => {
  const { run, notify } = setup();
  run(overrides);
  expect(apply).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalled();
});

it('never applies SUV limits to native values or native limits to SUV', () => {
  setup({ suv: false }).run();
  setup({ suv: false }).run({ ptUnit: 'SUV' });
  setup().run({ ptUnit: 'native', ptLower: 1500, ptUpper: 3000 });
  expect(apply).not.toHaveBeenCalled();
});

it.each([true, false])('accepts explicit bounds in the units of the decoded data (SUV %s)', suv => {
  const { run, pt, ct, mask } = setup({ suv });
  run({ ptUnit: suv ? 'SUV' : 'native', ptLower: '0', ptUpper: suv ? '10' : '15000' });
  expect(apply).toHaveBeenCalledWith(
    expect.any(Array),
    mask,
    [
      { volume: pt, lower: 0, upper: suv ? 10 : 15000 },
      { volume: ct, lower: -500, upper: 500 },
    ],
    expect.objectContaining({ segmentationId: 'mask', segmentIndex: 2 })
  );
});

it.each([true, false])(
  'takes the requested fraction of the maximum in the selected phase (SUV %s)',
  suv => {
    const { run, pt, ct, mask } = setup({ suv });
    run({ strategy: 'roi_stat', weight: 0.41 });
    expect(apply).toHaveBeenCalledWith(
      ['roi'],
      mask,
      [
        { volume: pt, lower: 4.1, upper: Infinity },
        { volume: ct, lower: -Infinity, upper: Infinity },
      ],
      expect.objectContaining({ viewport: { id: 'active' } })
    );
  }
);

it('rejects an empty sampling region before the previous mask is overwritten', () => {
  setup({ pixels: [] }).run({ strategy: 'roi_stat', weight: 0.41 });
  expect(apply).not.toHaveBeenCalled();
});
