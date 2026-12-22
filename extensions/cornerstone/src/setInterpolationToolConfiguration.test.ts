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

/** Runs the command of a switch while `activeTool` is the active tool. */
function toggle(buttonId: string, activeTool: string, value: boolean) {
  const { actions } = commandsModule({
    servicesManager: {
      services: {
        viewportGridService: { getActiveViewportId: () => 'viewport' },
        toolGroupService: {
          getActiveToolForViewport: () => activeTool,
          getToolGroupForViewport: () => ToolGroupManager.getToolGroup('default'),
          getToolGroup: ToolGroupManager.getToolGroup,
          getToolGroupIds: () => TOOL_GROUP_IDS,
        },
      },
    },
    commandsManager: {},
    extensionManager: {},
  } as never);
  const { commands } = getInterpolateSwitch(buttonId).option;

  actions[commands.commandName]({ ...commands.commandOptions, value });
}

describe('setInterpolationToolConfiguration', () => {
  beforeAll(() => {
    addTool(PlanarFreehandContourSegmentationTool);
    addTool(LivewireContourSegmentationTool);
    addTool(SplineContourSegmentationTool);
  });

  beforeEach(() => {
    TOOL_GROUP_IDS.forEach(toolGroupId => {
      const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
      toolGroup.addTool(PlanarFreehandContourSegmentationTool.toolName);
      toolGroup.addTool(LivewireContourSegmentationTool.toolName);
      SPLINE_TOOLS.forEach(toolName =>
        toolGroup.addToolInstance(toolName, SplineContourSegmentationTool.toolName)
      );
    });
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

  it.each([
    'PlanarFreehandContourSegmentationTool',
    'LivewireContourSegmentationTool',
    'SplineContourSegmentationTool',
  ])('keeps the setting when %s is selected', buttonId => {
    const { props } = segmentationToolbarButtons.find(({ id }) => id === buttonId);
    const run = jest.fn();

    buildButtonCommands(props as never, {}, { commandsManager: { run } } as never).forEach(
      command => command()
    );

    expect(run).toHaveBeenCalled();
    expect(run).not.toHaveBeenCalledWith(
      expect.objectContaining({ commandName: 'setInterpolationToolConfiguration' }),
      expect.anything()
    );
  });
});
