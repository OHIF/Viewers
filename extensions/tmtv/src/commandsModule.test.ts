import { cache } from '@cornerstonejs/core';
import { utilities } from '@cornerstonejs/tools';
import commandsModule from './commandsModule';

jest.mock('@ohif/core', () => ({ classes: { MetadataProvider: {} } }));
jest.mock('@cornerstonejs/core', () => ({
  cache: { getVolume: jest.fn() },
  utilities: { getViewportVolume: jest.fn((_viewport, volume) => volume) },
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
function setup({ canEdit = true, suv = true, mounted = true, pixels = [0, 8, 10, 2] } = {}) {
  const pt = {
    scaling: suv ? { PT: { suvbw: 0.004 } } : undefined,
    voxelManager: { forEach: callback => pixels.forEach(value => callback({ value })) },
  };
  const ct = {};
  const mask = {};
  const checkAccess = jest.fn(() => ({ allowed: canEdit }));
  const notify = jest.fn();
  (cache.getVolume as jest.Mock).mockImplementation(id => (id === 'PT' ? pt : ct));
  const services = {
    viewportGridService: {
      getActiveViewportId: () => 'active',
      getLayoutState: () => ({
        viewports: new Map([
          ['active', { assignment: { source: 'PT', layers: [{ displaySetId: 'CT' }] } }],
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
beforeEach(() => jest.clearAllMocks());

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
