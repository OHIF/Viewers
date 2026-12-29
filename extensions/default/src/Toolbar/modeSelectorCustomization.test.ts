import fs from 'fs';
import path from 'path';
import CustomizationService from '@ohif/core/src/services/CustomizationService/CustomizationService';
import { registerModeToolbar } from '../../../../modes/basic/src/modeCustomization';

const modeSelectorFile = path.resolve(
  __dirname,
  '../../../../platform/app/public/customizations/tools/modeSelector.jsonc'
);
// shortcut: removes whole-line comments only; use JSON5 if the file gets inline comments.
const modeSelectorModule = JSON.parse(
  fs.readFileSync(modeSelectorFile, 'utf8').replace(/^\s*\/\/.*$/gm, '')
);

/** Enters a mode the way the mode route does, and returns the buttons and sections it registers. */
function enterMode(configuration: Record<string, unknown>, primary: string[]) {
  const customizationService = new CustomizationService({ commandsManager: {}, configuration });
  customizationService.init({
    appConfig: {},
    registeredExtensionIds: [],
    getRegisteredExtensionIds: () => [],
    getModuleEntry: () => undefined,
  } as any);
  customizationService.onModeEnter();
  customizationService.setCustomizations({
    toolbarButtons: [],
    toolbarSections: [{ primary }],
    toolbarSectionAdditions: { primary: [] },
  });
  customizationService.applyModeCustomizations(['@ohif/mode-test', 'test']);

  const buttons = [];
  const sections: Record<string, string[]> = {};
  registerModeToolbar(
    {
      toolbarService: {
        register: added => buttons.push(...added),
        updateSection: (key, buttonIds) => {
          sections[key] = buttonIds;
        },
      },
    },
    {
      toolbarButtons: customizationService.getCustomization('toolbarButtons'),
      toolbarSections: customizationService.getCustomization('toolbarSections'),
      toolbarSectionAdditions: customizationService.getCustomization(
        'toolbarSectionAdditions'
      ) as any,
    }
  );
  return { buttons, sections };
}

describe('tools/modeSelector customization', () => {
  it('leaves the toolbar alone when it is not loaded', () => {
    const { buttons, sections } = enterMode({}, ['Zoom', 'Capture', 'Layout']);

    expect(buttons).toEqual([]);
    expect(sections.primary).toEqual(['Zoom', 'Capture', 'Layout']);
  });

  it('adds the mode selector after Capture', () => {
    const primary = ['Zoom', 'Capture', 'Layout'];
    const { buttons, sections } = enterMode(modeSelectorModule, primary);

    expect(buttons).toEqual([expect.objectContaining({ id: 'Mode', uiType: 'ohif.modeSelector' })]);
    expect(sections.primary).toEqual(['Zoom', 'Capture', 'Mode', 'Layout']);
    /** The shared section layout must not be changed in place. */
    expect(primary).toEqual(['Zoom', 'Capture', 'Layout']);
  });

  /** Returns the primary section after adding A and B after Capture, with X between them. */
  const addAroundCapture = (primary: string[]) => {
    const sections: Record<string, string[]> = {};
    registerModeToolbar(
      {
        toolbarService: {
          register: () => {},
          updateSection: (key, buttonIds) => {
            sections[key] = buttonIds;
          },
        },
      },
      {
        toolbarButtons: [],
        toolbarSections: { primary },
        toolbarSectionAdditions: {
          primary: [{ id: 'A', after: 'Capture' }, { id: 'X' }, { id: 'B', after: 'Capture' }],
        },
      } as any
    );
    return sections.primary;
  };

  it('keeps the listed order of additions that share an anchor', () => {
    expect(addAroundCapture(['Zoom', 'Capture', 'Layout'])).toEqual([
      'Zoom',
      'Capture',
      'A',
      'B',
      'Layout',
      'X',
    ]);
  });

  it('adds each button last when the section lacks its anchor', () => {
    expect(addAroundCapture(['Zoom'])).toEqual(['Zoom', 'A', 'X', 'B']);
  });

  it('adds it last in a mode without a Capture button', () => {
    expect(enterMode(modeSelectorModule, ['Zoom', 'Pan']).sections.primary).toEqual([
      'Zoom',
      'Pan',
      'Mode',
    ]);
  });
});
