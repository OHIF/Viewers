jest.mock('@cornerstonejs/ai', () => ({ ONNXSegmentationController: class {} }));
jest.mock('@cornerstonejs/labelmap-interpolation', () => ({}));
jest.mock('./initCornerstoneTools', () => ({
  toolNames: { PlanarFreehandROI: 'PlanarFreehandROI' },
}));
jest.mock('@ohif/extension-default', () => ({
  callInputDialogAutoComplete: jest.fn(),
  createReportAsync: jest.fn(),
  colorPickerDialog: jest.fn(),
  callInputDialog: jest.fn(),
}));

import commandsModule from './commandsModule';

import { display, segmentation, utilities, SegmentBidirectionalTool } from '@cornerstonejs/tools';

jest.mock('@cornerstonejs/tools', () => {
  const tools = jest.requireActual('@cornerstonejs/tools');
  return {
    ...tools,
    SegmentBidirectionalTool: { hydrate: jest.fn() },
    utilities: {
      ...tools.utilities,
      segmentation: {
        ...tools.utilities.segmentation,
        getUniqueSegmentIndices: jest.fn(() => [1]),
        getSegmentLargestBidirectional: jest.fn(),
      },
    },
  };
});

const target = { segmentationId: 'mask', segmentIndex: 1 };
type Axis = Awaited<
  ReturnType<typeof utilities.segmentation.getSegmentLargestBidirectional>
>[number];
const bidirectional: Axis = {
  segmentIndex: 1,
  majorAxis: [
    [10, 20, 0],
    [3, 4, 0],
  ],
  minorAxis: [
    [2, 1, 0],
    [5, 3, 0],
  ],
  maxMajor: 11,
  maxMinor: 5,
};
const worker = jest.mocked(utilities.segmentation.getSegmentLargestBidirectional);
const hydrate = jest.mocked(SegmentBidirectionalTool.hydrate);
function add() {
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 1: {}, 2: {} },
      representation: { type: 'Labelmap', data: { imageIds: [] } },
      source: { FrameOfReferenceUID: 'frame' },
    },
  ] as never);
}
function pane(id: string, group: number) {
  return {
    id,
    renderingEngineId: 'engine',
    type: 'planar',
    element: document.createElement('div'),
    group,
    getFrameOfReferenceUID: () => 'frame',
    getViewReference() {
      return {
        FrameOfReferenceUID: 'frame',
        dimensionGroupNumber: this.group,
        displaySetId: 'source',
      };
    },
    getDisplaySets: () => [{ displaySetId: 'source' }],
  };
}
function start() {
  add();
  const left = pane('left', 10);
  const right = pane('right', 20);
  const panes = { left, right };
  let active = 'left';
  const run = jest.fn();
  const segmentationService = {
    getSegmentation: segmentation.state.getSegmentation,
    addOrUpdateSegmentation: jest.fn(),
  };
  const { actions } = commandsModule({
    servicesManager: {
      services: {
        segmentationService,
        cornerstoneViewportService: { getCornerstoneViewport: id => panes[id] },
        viewportGridService: { getActiveViewportId: () => active },
      },
    },
    commandsManager: { run },
    extensionManager: {},
  } as never) as unknown as {
    actions: { runSegmentBidirectional: (args: typeof target) => Promise<void> };
  };
  let finish;
  worker.mockReturnValueOnce(
    new Promise(resolve => {
      finish = () => resolve([{ ...bidirectional }]);
    })
  );
  hydrate.mockReturnValue({ annotationUID: 'axis-10' } as never);
  const completion = actions.runSegmentBidirectional(target);
  return {
    left,
    panes,
    selectOther: () => {
      active = 'right';
    },
    run,
    async resolve() {
      finish();
      await completion;
    },
  };
}

afterEach(() => {
  segmentation.removeAllSegmentations();
  jest.clearAllMocks();
});

it('measures the original pane, without navigating a pane that became active later', async () => {
  const { left, selectOther, run, resolve } = start();
  selectOther();
  await resolve();
  expect(worker).toHaveBeenCalledWith(expect.objectContaining({ viewport: left }));
  expect(hydrate).toHaveBeenCalledWith(
    left,
    [bidirectional.majorAxis, bidirectional.minorAxis],
    target
  );
  expect(run).not.toHaveBeenCalled();
  expect(segmentation.state.getSegmentation('mask').segments[1].cachedStats).toMatchObject({
    dimensionGroups: { 10: { namedStats: { bidirectional: { annotationUID: 'axis-10' } } } },
  });
});

it.each(['lock', 'view', 'phase', 'reload', 'replace'])(
  'drops an obsolete result after %s',
  async reason => {
    const { left, panes, run, resolve } = start();
    if (reason === 'lock') display.setLocked(target, true);
    if (reason === 'view')
      display.forViewport(left as never).set({ collections: { default: 'view' } });
    if (reason === 'phase') left.group = 20;
    if (reason === 'reload') {
      segmentation.removeAllSegmentations();
      add();
    }
    if (reason === 'replace') panes.left = pane('left', 10);
    await resolve();
    expect(hydrate).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  }
);
