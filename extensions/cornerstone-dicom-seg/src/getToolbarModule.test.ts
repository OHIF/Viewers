import ToolbarService from '@ohif/core/src/services/ToolBarService';
import { getToolbarModule } from './getToolbarModule';

jest.mock('@ohif/extension-default', () => ({ useUIStateStore: jest.fn() }));
jest.mock('./components/LogicalContourOperationsOptions', () => () => null);
jest.mock('./components/SimplifyContourOptions', () => () => null);
jest.mock('./components/SmoothContoursOptions', () => () => null);

const EVALUATOR = 'evaluate.cornerstone.segmentation.synchronizeInterpolateContours';

/** A tool group whose tools have the given interpolation setting. */
const createToolGroup = (interpolationByTool: Record<string, boolean | undefined>) => ({
  hasTool: toolName => toolName in interpolationByTool,
  getToolInstance: toolName => ({
    configuration:
      interpolationByTool[toolName] === undefined
        ? {}
        : { interpolation: { enabled: interpolationByTool[toolName] } },
  }),
});

function createToolbar(toolGroups: Record<string, ReturnType<typeof createToolGroup>>) {
  const services = {
    toolGroupService: {
      getToolGroupIds: () => Object.keys(toolGroups),
      getToolGroup: id => toolGroups[id],
    },
  } as Record<string, unknown>;
  const toolbarService = new ToolbarService(
    {} as never,
    { modules: {} } as never,
    { services } as never
  );
  services.toolbarService = toolbarService;

  const { evaluate } = getToolbarModule({ servicesManager: { services } } as never).find(
    ({ name }) => name === EVALUATOR
  );
  toolbarService.registerEvaluateFunction(EVALUATOR, evaluate);

  toolbarService.register(
    ['Freehand', 'Livewire', 'Spline'].map(toolName => ({
      id: toolName,
      uiType: 'ohif.toolBoxButton',
      props: {
        evaluate: [{ name: EVALUATOR, interpolateOptionId: `${toolName}Interpolate`, toolName }],
        options: [{ id: `${toolName}Interpolate`, type: 'switch', value: false }],
      },
    })) as never
  );

  return {
    getSwitchValues: () => {
      toolbarService.refreshToolbarState({ viewportId: 'viewport' });
      return ['Freehand', 'Livewire', 'Spline'].map(
        id => toolbarService.getOptionById(toolbarService.getButton(id), `${id}Interpolate`).value
      );
    },
  };
}

describe('synchronizeInterpolateContours', () => {
  it('shows the setting of the tools on the switch of every contour button', () => {
    const toolGroups = {
      volume3d: createToolGroup({}),
      default: createToolGroup({ Freehand: true, Livewire: true, Spline: true }),
    };
    const { getSwitchValues } = createToolbar(toolGroups);

    expect(getSwitchValues()).toEqual([true, true, true]);

    toolGroups.default = createToolGroup({ Freehand: false, Livewire: false, Spline: undefined });

    expect(getSwitchValues()).toEqual([false, false, false]);
  });

  it('keeps the value of a switch whose tool is in no tool group', () => {
    const { getSwitchValues } = createToolbar({ default: createToolGroup({ Freehand: true }) });

    expect(getSwitchValues()).toEqual([true, false, false]);
  });
});
