import {
  addTool,
  LivewireContourSegmentationTool,
  PlanarFreehandContourSegmentationTool,
  SplineContourSegmentationTool,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import { buildButtonCommands } from '@ohif/core/src/utils/buildButtonCommands';
import commandsModule from './commandsModule';
import { segmentationToolbarButtons } from './customizations/segmentationToolbarCustomization';

jest.mock('@ohif/extension-default', () => ({}));
jest.mock('@ohif/ui-next', () => ({}));
jest.mock('./utils/CornerstoneViewportDownloadForm', () => () => null);

const SPLINE_TOOLS = ['CatmullRomSplineROI', 'LinearSplineROI', 'BSplineROI'];
const CONTOUR_TOOLS = [
  PlanarFreehandContourSegmentationTool.toolName,
  LivewireContourSegmentationTool.toolName,
  ...SPLINE_TOOLS,
];
const TOOL_GROUP_IDS = ['default', 'mpr'];

/** The "Interpolate Contours" switch of a contour tool button, and its evaluator. */
function getInterpolateSwitch(buttonId: string) {
  const { props } = segmentationToolbarButtons.find(({ id }) => id === buttonId);
  const evaluator = props.evaluate.find(
    ({ name }) => name === 'evaluate.cornerstone.segmentation.synchronizeInterpolateContours'
  );
  const option = props.options.find(
    ({ commands }) => commands.commandName === 'setInterpolationToolConfiguration'
  );
  return { evaluator, option };
}

function getEnabledTools(toolGroupId: string) {
  const toolGroup = ToolGroupManager.getToolGroup(toolGroupId);
  return CONTOUR_TOOLS.filter(
    toolName => toolGroup.getToolInstance(toolName).configuration.interpolation?.enabled
  );
}

const refreshToolbarState = jest.fn();

function getActions(activeTool: string) {
  return commandsModule({
    servicesManager: {
      services: {
        viewportGridService: { getActiveViewportId: () => 'viewport' },
        toolGroupService: {
          getActiveToolForViewport: () => activeTool,
          getToolGroupForViewport: () => ToolGroupManager.getToolGroup('default'),
          getToolGroup: ToolGroupManager.getToolGroup,
          getToolGroupIds: () => ToolGroupManager.getAllToolGroups().map(({ id }) => id),
        },
        toolbarService: { refreshToolbarState },
      },
    },
    commandsManager: {},
    extensionManager: {},
  } as never).actions;
}

/** Runs the command of a switch while `activeTool` is the active tool. */
function toggle(buttonId: string, activeTool: string, value: boolean) {
  const { commands } = getInterpolateSwitch(buttonId).option;

  getActions(activeTool)[commands.commandName]({ ...commands.commandOptions, value });
}

function createToolGroup(toolGroupId: string) {
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
  toolGroup.addTool(PlanarFreehandContourSegmentationTool.toolName);
  toolGroup.addTool(LivewireContourSegmentationTool.toolName);
  SPLINE_TOOLS.forEach(toolName =>
    toolGroup.addToolInstance(toolName, SplineContourSegmentationTool.toolName)
  );
}

describe('setInterpolationToolConfiguration', () => {
  beforeAll(() => {
    addTool(PlanarFreehandContourSegmentationTool);
    addTool(LivewireContourSegmentationTool);
    addTool(SplineContourSegmentationTool);
  });

  beforeEach(() => {
    refreshToolbarState.mockClear();
    TOOL_GROUP_IDS.forEach(createToolGroup);
  });

  afterEach(() => {
    ToolGroupManager.destroy();
  });

  it.each([
    ['PlanarFreehandContourSegmentationTool', 'PlanarFreehandContourSegmentationTool'],
    ['LivewireContourSegmentationTool', 'LivewireContourSegmentationTool'],
    ['SplineContourSegmentationTool', 'LinearSplineROI'],
  ])('sets every contour tool from the switch of %s', (buttonId, activeTool) => {
    toggle(buttonId, activeTool, true);
    TOOL_GROUP_IDS.forEach(id => expect(getEnabledTools(id)).toEqual(CONTOUR_TOOLS));

    toggle(buttonId, activeTool, false);
    TOOL_GROUP_IDS.forEach(id => expect(getEnabledTools(id)).toEqual([]));
  });

  it('turns off for one tool what another tool turned on', () => {
    toggle('PlanarFreehandContourSegmentationTool', 'PlanarFreehandContourSegmentationTool', true);
    toggle('SplineContourSegmentationTool', 'CatmullRomSplineROI', false);

    expect(getEnabledTools('default')).toEqual([]);
  });

  it.each([
    'PlanarFreehandContourSegmentationTool',
    'LivewireContourSegmentationTool',
    'SplineContourSegmentationTool',
  ])('synchronizes the switch that %s shows', buttonId => {
    const { evaluator, option } = getInterpolateSwitch(buttonId);

    expect(evaluator.interpolateOptionId).toBe(option.id);
    expect(CONTOUR_TOOLS).toContain(evaluator.toolName);
  });

  it('refreshes the switches after it set the tools', () => {
    refreshToolbarState.mockImplementationOnce(() => {
      expect(getEnabledTools('default')).toEqual(CONTOUR_TOOLS);
    });

    toggle('LivewireContourSegmentationTool', 'LivewireContourSegmentationTool', true);

    expect(refreshToolbarState).toHaveBeenCalledWith({ viewportId: 'viewport' });
  });

  it('sets a tool group that was created later when a tool is selected', () => {
    const buttonId = 'PlanarFreehandContourSegmentationTool';
    const { props } = segmentationToolbarButtons.find(({ id }) => id === buttonId);
    const actions = getActions(buttonId);
    const commandsManager = {
      run: ({ commandName, commandOptions }, options) =>
        commandName === 'setInterpolationToolConfiguration' &&
        actions[commandName]({ ...commandOptions, ...options }),
    };
    createToolGroup('late');

    // The refresh of the toolbar gives every switch the value of the setting.
    const options = props.options.map(option => ({ ...option, value: true }));
    buildButtonCommands({ ...props, options } as never, {}, { commandsManager } as never).forEach(
      command => command()
    );

    expect(getEnabledTools('late')).toEqual(CONTOUR_TOOLS);
  });
});
