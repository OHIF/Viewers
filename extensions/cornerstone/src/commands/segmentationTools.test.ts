import { segmentation as cstSegmentation, utilities as cstUtils } from '@cornerstonejs/tools';
import segmentationToolsCommands from './segmentationTools';

const segmentationUtilities = cstSegmentation.utilities as unknown as Record<string, jest.Mock>;
const mockAI = jest.requireMock('@cornerstonejs/ai').controller;
const mockToolGroupHasAIBrush = { value: true };

jest.mock('@ohif/i18n', () => ({ t: (key: string) => key }));
jest.mock('../initCornerstoneTools', () => ({ toolNames: { SegmentLabel: 'SegmentLabel' } }));
// The controller is made when the module loads, before this file's constants.
jest.mock('@cornerstonejs/ai', () => {
  const controller = {
    enabled: false,
    initModel: jest.fn(async () => undefined),
    initViewport: jest.fn(),
    disconnectViewport: jest.fn(),
  };
  return { ONNXSegmentationController: jest.fn(() => controller), controller };
});
jest.mock('@cornerstonejs/tools', () => ({
  display: { defaultSegmentColor: jest.fn(index => [index, 0, 0, 255]) },
  segmentation: {
    getPreview: jest.fn(),
    utilities: {
      removeContourIslands: jest.fn(),
      smoothContours: jest.fn(),
      removeContourHoles: jest.fn(),
      decimateContours: jest.fn(),
      convertContourHoles: jest.fn(() => 4),
    },
  },
  utilities: {
    contourSegmentation: {
      LogicalOperation: { Union: 0, Subtract: 1, Intersect: 2, XOR: 3 },
      add: jest.fn(),
      subtract: jest.fn(),
      intersect: jest.fn(),
      xor: jest.fn(() => 7),
      copy: jest.fn(() => 3),
    },
    segmentation: { getBrushSizeForToolGroup: jest.fn(), setBrushSizeForToolGroup: jest.fn() },
  },
  ToolGroupManager: {
    getToolGroup: jest.fn(() => ({
      setToolPassive: jest.fn(),
      hasTool: () => mockToolGroupHasAIBrush.value,
    })),
  },
  SplineContourSegmentationTool: class {},
  LabelmapBaseTool: class {},
  SegmentSelectTool: { toolName: 'SegmentSelect' },
  SegmentLabelTool: { toolName: 'SegmentLabel' },
}));

function setup() {
  const viewports = {
    a: { id: 'a', isDestroyed: false },
    b: { id: 'b', isDestroyed: false },
  };
  let activeViewportId = 'a';
  const listeners = new Map<string, () => void>();
  const viewportGridService = {
    EVENTS: { ACTIVE_VIEWPORT_ID_CHANGED: 'active' },
    getActiveViewportId: () => activeViewportId,
    getState: () => ({
      viewports: new Map([
        ['a', {}],
        ['b', {}],
      ]),
    }),
    subscribe: jest.fn((event: string, callback: () => void) => {
      listeners.set(event, callback);
      return { unsubscribe: () => listeners.delete(event) };
    }),
  };
  const services = {
    viewportGridService,
    toolbarService: { refreshToolbarState: jest.fn() },
    toolGroupService: { getToolGroupIds: () => ['default'] },
    cornerstoneViewportService: {
      EVENTS: {},
      getCornerstoneViewport: (id: string) => viewports[id],
      getRenderingEngine: () => ({ render: jest.fn() }),
    },
    segmentationService: {
      getActiveSegmentation: () => ({ segmentationId: 'seg' }),
      getActiveSegment: () => ({ segmentIndex: 2 }),
      getNextAvailableSegmentIndex: () => 3,
    },
    customizationService: { getCustomization: jest.fn() },
  };
  const commandsManager = { runCommand: jest.fn() };
  const { actions } = segmentationToolsCommands({
    servicesManager: { services },
    commandsManager,
  } as never);
  return {
    actions,
    viewports,
    listeners,
    commandsManager,
    setActive: (id: string) => {
      activeViewportId = id;
      listeners.get('active')?.();
    },
  };
}

describe('segmentation tool commands', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAI.enabled = false;
    mockToolGroupHasAIBrush.value = true;
  });

  it('accepts the preview of the active pane first, then one left in another pane', () => {
    const { actions, viewports } = setup();
    const preview = { accept: jest.fn(() => true), reject: jest.fn() };
    (cstSegmentation.getPreview as jest.Mock).mockImplementation(viewport =>
      viewport === viewports.b ? preview : undefined
    );

    expect(actions.acceptPreview()).toBe(true);

    expect((cstSegmentation.getPreview as jest.Mock).mock.calls.map(([v]) => v.id)).toEqual([
      'a',
      'b',
    ]);
    expect(preview.accept).toHaveBeenCalledTimes(1);
    expect(preview.reject).not.toHaveBeenCalled();
  });

  it('rejects on Escape and cancels a measurement being drawn', () => {
    const { actions, commandsManager } = setup();
    const preview = { accept: jest.fn(), reject: jest.fn(() => true) };
    (cstSegmentation.getPreview as jest.Mock).mockReturnValue(preview);

    actions.cancelActiveOperation();

    expect(preview.reject).toHaveBeenCalledTimes(2);
    expect(commandsManager.runCommand).toHaveBeenCalledWith('cancelMeasurement');
  });

  it('duplicates a contour segment into a new segment with the next label and color, undoably', () => {
    const { actions, viewports } = setup();

    actions.copyContourSegment({ sourceSegmentInfo: { segmentationId: 'seg', segmentIndex: 1 } });

    expect(cstUtils.contourSegmentation.copy).toHaveBeenCalledWith(
      { segmentationId: 'seg', segmentIndex: 1 },
      {
        segmentationId: 'seg',
        segmentIndex: 3,
        label: 'Segment 3',
        color: [3, 0, 0, 255],
        viewport: viewports.a,
        recordHistory: true,
      }
    );
  });

  it('edits the contours of the selected segment in the active pane, undoably', () => {
    const { actions, viewports } = setup();

    actions.smoothContours();
    expect(segmentationUtilities.convertContourHoles).not.toHaveBeenCalled();
    expect(actions.convertContourHoles()).toBe(4);

    const options = { viewport: viewports.a, recordHistory: true };
    expect(segmentationUtilities.smoothContours).toHaveBeenCalledWith('seg', 2, options);
    expect(segmentationUtilities.convertContourHoles).toHaveBeenCalledWith({
      from: { segmentationId: 'seg', segmentIndex: 2 },
      to: { segmentationId: 'seg', segmentIndex: 3 },
      ...options,
    });
  });

  it('runs a logical contour operation into its result segment, undoably', () => {
    const { actions, viewports } = setup();
    const a = { segmentationId: 'seg', segmentIndex: 1 };
    const b = { segmentationId: 'seg', segmentIndex: 2 };

    const result = actions.applyLogicalContourOperation({
      segmentAInfo: a,
      segmentBInfo: b,
      resultSegmentInfo: { segmentationId: 'seg', segmentIndex: 5 },
      logicalOperation: 3,
    });

    expect(result).toBe(7);
    expect(cstUtils.contourSegmentation.xor).toHaveBeenCalledWith(a, b, {
      viewport: viewports.a,
      recordHistory: true,
      segmentationId: 'seg',
      segmentIndex: 5,
    });
  });

  it('runs AI assist in the active pane and follows the pane while it is on', async () => {
    const { actions, viewports, setActive, listeners, commandsManager } = setup();

    await actions.toggleLabelmapAssist();

    expect(mockAI.enabled).toBe(true);
    expect(mockAI.initModel).toHaveBeenCalled();
    expect(mockAI.initViewport).toHaveBeenLastCalledWith(viewports.a);
    expect(commandsManager.runCommand).toHaveBeenCalledWith(
      'setToolActiveToolbar',
      expect.objectContaining({ toolName: 'CircularBrushForAutoSegmentAI' })
    );

    setActive('b');
    expect(mockAI.initViewport).toHaveBeenLastCalledWith(viewports.b);

    await actions.toggleLabelmapAssist();

    expect(mockAI.enabled).toBe(false);
    expect(mockAI.disconnectViewport).toHaveBeenCalledWith(viewports.b);
    expect(listeners.size).toBe(0);
  });

  it('turns AI assist off once no tool group has its brush, as after leaving the mode', async () => {
    const { actions, setActive, listeners } = setup();
    await actions.toggleLabelmapAssist();
    mockAI.initViewport.mockClear();

    mockToolGroupHasAIBrush.value = false;
    setActive('b');

    expect(mockAI.enabled).toBe(false);
    expect(mockAI.initViewport).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });
});
