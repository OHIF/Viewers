/**
 * What the segmentation mode sets up on entry, with the capability packs, the
 * tools and the tool groups that the viewer really uses.
 */
import fs from 'fs';
import path from 'path';
import { adaptersSR } from '@cornerstonejs/adapters';
import { Enums } from '@cornerstonejs/tools';
import { CustomizationService } from '@ohif/core';

import initCornerstoneTools, {
  toolNames,
} from '../../../extensions/cornerstone/src/initCornerstoneTools';
import { MAPPING_OF_TOOL } from '../../../extensions/cornerstone/src/initMeasurementService';
import ToolGroupService from '../../../extensions/cornerstone/src/services/ToolGroupService/ToolGroupService';
import segmentationToolbarPacks from '../../../extensions/cornerstone/src/customizations/segmentationToolbarCustomization';
import toolbarPacks from '../../../extensions/cornerstone/src/customizations/toolbarButtonsCustomization';
import getToolGroupPacks from '../../../extensions/cornerstone/src/customizations/toolGroupToolsCustomization';
import mode from './index';

// The calibration line imports its dialog from here. No test opens one.
jest.mock('@ohif/extension-default', () => ({}));

const { modeInstance } = mode;

/** The tools of the findings that a stored report can load as measurements. */
const REPORT_TOOLS = [
  ...adaptersSR.Cornerstone3D.MeasurementReport.measurementAdapterByToolType.keys(),
].filter(toolName => toolName in MAPPING_OF_TOOL);

const annotationToolsFile = path.resolve(
  __dirname,
  '../../../platform/app/public/customizations/segmentation/segmentationAnnotationTools.jsonc'
);

let leave = () => {};

/** Enters the mode as its route does, with a customization file on top. */
function enter(file?: string) {
  const configuration = file
    ? // shortcut: removes whole-line comments only.
      JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, ''))
    : {};
  const commandsManager = { run: (_command: string, { tools }) => tools, runCommand: jest.fn() };
  const customizationService = new CustomizationService({
    configuration,
    commandsManager,
  } as never);
  customizationService.setCustomizations(
    { ...toolbarPacks, ...segmentationToolbarPacks, ...getToolGroupPacks({ commandsManager }) },
    customizationService.Scope.Default
  );
  const { rightPanels } = modeInstance.routes[0].layoutTemplate().props;
  const { toolbarButtons, toolbarSections, toolGroupAdditions } = modeInstance;
  customizationService.setCustomizations({
    rightPanels,
    toolbarButtons,
    toolbarSections,
    toolGroupAdditions,
  } as never);
  customizationService.applyModeCustomizations([modeInstance.id, modeInstance.routeName]);

  const sections: Record<string, string[]> = {};
  const services = {
    customizationService,
    toolbarService: {
      register: jest.fn(),
      updateSection: (section: string, buttons: string[]) => (sections[section] = buttons),
    },
    segmentationService: { EVENTS: {}, subscribe: () => ({ unsubscribe: jest.fn() }) },
  } as unknown as AppTypes.Services;
  const servicesManager = { services } as AppTypes.ServicesManager;
  const toolGroupService = new ToolGroupService(servicesManager);
  services.toolGroupService = toolGroupService;
  modeInstance.onModeEnter({
    servicesManager,
    commandsManager,
    extensionManager: { getModuleEntry: () => ({ exports: { toolNames, Enums } }) },
  } as never);
  leave = () => {
    modeInstance.onModeExit();
    toolGroupService.destroy();
  };
  return {
    sections,
    rightPanels: customizationService.getValue<string[]>('rightPanels'),
    getGroup: (id: string) => toolGroupService.getToolGroup(id),
    /** The tools that the composition adds to a group, once for each time that it adds them. */
    getAddedTools: (id: string) =>
      customizationService
        .getValue<Record<string, { passive: { toolName: string }[] }[]>>('toolGroupAdditions')
        [id].flatMap(({ passive }) => passive.map(({ toolName }) => toolName)),
  };
}

beforeAll(() => {
  // jsdom has none, and Cornerstone makes the cursor of an active tool with it.
  URL.createObjectURL = () => 'blob:cursor';
  initCornerstoneTools(undefined);
});

afterEach(() => leave());

it.each(['default', 'mpr'])(
  'draws every finding of a report and lets the reader edit it in the %s tool group',
  id => {
    const group = enter().getGroup(id);

    expect(REPORT_TOOLS).toEqual(expect.arrayContaining(['Length', 'Bidirectional', 'SplineROI']));
    // A passive tool draws and moves its annotations, and takes no mouse button. An enabled
    // one only draws them, and Cornerstone draws nothing for a tool that the group lacks.
    const { Passive } = Enums.ToolModes;
    expect(REPORT_TOOLS.map(name => [name, group.getToolOptions(name)?.mode])).toEqual(
      REPORT_TOOLS.map(name => [name, Passive])
    );
    expect(group.getActivePrimaryMouseButtonTool()).toBe(toolNames.WindowLevel);
  }
);

it('starts on the segmentation tools and offers the measurements in a tab after them', () => {
  const { sections, rightPanels } = enter();

  expect(rightPanels).toEqual([
    '@ohif/extension-cornerstone.panelModule.panelSegmentationWithToolsLabelMap',
    '@ohif/extension-cornerstone.panelModule.panelSegmentationWithToolsContour',
    '@ohif/extension-cornerstone.panelModule.panelMeasurement',
  ]);
  expect(sections.primary).not.toContain('MeasurementTools');
});

it('gets the measurement buttons, and nothing twice, from segmentationAnnotationTools', () => {
  const standard = enter();
  leave();
  const customized = enter(annotationToolsFile);

  expect(customized.sections.primary).toEqual(['MeasurementTools', ...standard.sections.primary]);
  expect(customized.rightPanels).toEqual(standard.rightPanels);
  // The file adds buttons only: each one needs a tool that the mode already has.
  const { MeasurementTools } = customized.sections;
  expect(MeasurementTools).toContain('Length');
  for (const id of ['default', 'mpr']) {
    expect(customized.getAddedTools(id)).toEqual(standard.getAddedTools(id));
    const group = customized.getGroup(id);
    expect(MeasurementTools.filter(name => !group.hasTool(name))).toEqual([]);
  }
});
