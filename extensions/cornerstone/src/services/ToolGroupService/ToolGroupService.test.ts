import { eventTarget } from '@cornerstonejs/core';
import { Enums, OrientationControllerTool, ToolGroupManager } from '@cornerstonejs/tools';

import ToolGroupService from './ToolGroupService';

const createService = () =>
  new ToolGroupService({
    services: {
      cornerstoneViewportService: {},
      viewportGridService: {},
      uiNotificationService: {},
      customizationService: { getCustomization: jest.fn() },
    },
  } as unknown as AppTypes.ServicesManager);

// What Cornerstone raises when a tool group arms a tool on the primary mouse button.
const activatePrimaryTool = (toolName: string) =>
  eventTarget.dispatchEvent(
    new CustomEvent(Enums.Events.TOOL_ACTIVATED, {
      detail: {
        toolGroupId: 'default',
        toolName,
        toolBindingsOptions: { bindings: [{ mouseButton: Enums.MouseBindings.Primary }] },
      },
    })
  );

describe('ToolGroupService tool activation across modes', () => {
  let service: ToolGroupService;

  afterEach(() => {
    service?.destroy();
  });

  it('announces a primary tool activation in the first mode', () => {
    service = createService();
    service.onModeEnter();
    const onPrimary = jest.fn();
    service.subscribe(service.EVENTS.PRIMARY_TOOL_ACTIVATED, onPrimary);

    activatePrimaryTool('SphereBrush');

    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(onPrimary).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'SphereBrush' }));
  });

  it('still announces it after the mode is left and entered again', () => {
    // Leaving the mode destroys the tool groups and, with them, the TOOL_ACTIVATED
    // listener. Switching study from inside the viewer is exactly this sequence, and
    // every subscriber to PRIMARY_TOOL_ACTIVATED went deaf after it.
    service = createService();
    service.onModeEnter();
    service.onModeExit();
    service.onModeEnter();
    const onPrimary = jest.fn();
    service.subscribe(service.EVENTS.PRIMARY_TOOL_ACTIVATED, onPrimary);

    activatePrimaryTool('SphereBrush');

    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it('stays silent between leaving a mode and entering the next', () => {
    service = createService();
    service.onModeEnter();
    service.onModeExit();
    const onPrimary = jest.fn();
    service.subscribe(service.EVENTS.PRIMARY_TOOL_ACTIVATED, onPrimary);

    activatePrimaryTool('SphereBrush');

    expect(onPrimary).not.toHaveBeenCalled();
  });
});

describe('mode ownership', () => {
  let service: ToolGroupService;

  beforeEach(() => {
    service = createService();
  });

  afterEach(() => {
    service.destroy();
    ToolGroupManager.destroy();
  });

  it('starts listening on mode entry and never subscribes twice', () => {
    const onPrimary = jest.fn();
    service.subscribe(service.EVENTS.PRIMARY_TOOL_ACTIVATED, onPrimary);
    activatePrimaryTool('Length');
    expect(onPrimary).not.toHaveBeenCalled();
    service.onModeEnter();
    service.onModeEnter();
    activatePrimaryTool('Length');
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it('lets Cornerstone disable owned tools once, leaving independent groups alone', () => {
    const preview = ToolGroupManager.createToolGroup('preview');
    const group = service.createToolGroup('volume3d');
    const onSetToolDisabled = jest.fn();
    Object.assign(group.getToolInstances(), {
      [OrientationControllerTool.toolName]: { mode: Enums.ToolModes.Enabled, onSetToolDisabled },
    });

    service.onModeExit();
    expect(onSetToolDisabled).toHaveBeenCalledTimes(1);
    expect(ToolGroupManager.getToolGroup('volume3d')).toBeUndefined();
    expect(ToolGroupManager.getToolGroup('preview')).toBe(preview);
    expect(service.getToolGroupIds()).toEqual([]);
  });

  it('a group recreated with the same id starts with no stale bindings', () => {
    service.createToolGroup('reading');
    service.setToolBindings('reading', 'WindowLevel', [
      { mouseButton: Enums.MouseBindings.Primary },
    ]);
    service.destroyToolGroup('reading');
    service.createToolGroup('reading');
    expect(service.getToolBindings('reading', 'WindowLevel')).toBeUndefined();
  });
});
