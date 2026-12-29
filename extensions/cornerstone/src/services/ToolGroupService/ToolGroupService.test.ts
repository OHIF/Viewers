import { eventTarget } from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  Enums,
  LengthTool,
  OrientationControllerTool,
  SegmentBidirectionalTool,
  ToolGroupManager,
} from '@cornerstonejs/tools';

import { markOutdated } from '../../utils/outdatedBidirectionals';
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

describe('the text of the line of a segment on the image', () => {
  const { toolName } = SegmentBidirectionalTool;
  const siteLines = () => ['Site 10'];
  let service: ToolGroupService;
  let data: Record<string, unknown>;
  const configurationOf = (name: string) =>
    ToolGroupManager.getToolGroup('reading').getToolInstance(name).configuration;
  const text = () => configurationOf(toolName).getTextLines(data, 'imageId:a');
  const line = (configuration = {}) => ({ toolName, configuration }) as never;

  beforeAll(() => [SegmentBidirectionalTool, LengthTool].forEach(tool => addTool(tool)));
  beforeEach(() => {
    service = createService();
    annotation.state.addAnnotation({
      annotationUID: 'line',
      metadata: { toolName, FrameOfReferenceUID: 'FOR' },
      data: {
        handles: { points: [[1, 2, 3]] },
        cachedStats: { 'imageId:a': { length: 10, width: 5, unit: 'mm' } },
      },
    } as never);
    const record = annotation.state.getAnnotation('line');
    data = record.data;
    markOutdated([record]);
  });
  afterEach(() => {
    service.destroy();
    ToolGroupManager.destroy();
    annotation.state.removeAllAnnotations();
  });

  it('says after the numbers of the tool that the segment changed', () => {
    service.createToolGroupAndAddTools('reading', { passive: [line()] });
    expect(text()).toEqual([
      expect.stringMatching(/^L: 10/),
      expect.stringMatching(/^W: 5/),
      'Segment changed',
    ]);
  });

  it('says it after the text of a site, and leaves the other tools alone', () => {
    const group = service.createToolGroup('reading');
    const read = jest.spyOn(group, 'getToolConfiguration');
    service.addToolsToToolGroup('reading', {
      active: [
        { toolName: LengthTool.toolName, configuration: { getTextLines: siteLines } as never },
      ],
      passive: [line({ getTextLines: siteLines })],
    });
    expect(text()).toEqual(['Site 10', 'Segment changed']);
    expect(configurationOf(LengthTool.toolName).getTextLines).toBe(siteLines);
    expect(read.mock.calls).toEqual([[toolName, 'getTextLines']]);
  });

  it('says it once when the tool is added again, and renders nothing for that', () => {
    const group = service.createToolGroup('reading');
    const set = jest.spyOn(group, 'setToolConfiguration');
    // Cornerstone takes the second of these: the tool had no mode yet.
    service.addToolsToToolGroup('reading', {
      active: [line()],
      passive: [line({ getTextLines: siteLines })],
    });
    expect(text()).toEqual(['Site 10', 'Segment changed']);
    service.addToolsToToolGroup('reading', { passive: [line()] });
    service.addToolsToToolGroup('reading', { passive: [{ toolName: LengthTool.toolName }] });
    expect(text()).toEqual(['Site 10', 'Segment changed']);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('asks nothing of a group without the tool', () => {
    const group = service.createToolGroup('reading');
    const read = jest.spyOn(group, 'getToolConfiguration');
    service.addToolsToToolGroup('reading', { passive: [{ toolName: LengthTool.toolName }] });
    expect(read).not.toHaveBeenCalled();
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
