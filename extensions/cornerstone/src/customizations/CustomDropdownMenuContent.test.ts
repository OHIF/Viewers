/**
 * Save in the menu of the segmentation panel. The commands manager and the report around a save are
 * the real ones. The store is a stand-in that refuses.
 */
import { createElement } from 'react';
import { render } from '@testing-library/react';
import { CommandsManager } from '@ohif/core';
import createReportAsync from '../../../default/src/Actions/createReportAsync';
import { CustomDropdownMenuContent } from './CustomDropdownMenuContent';

const mockSystem = { commandsManager: undefined as CommandsManager | undefined };
// Each from its own file: the index loads every service of the platform, and Cornerstone.
jest.mock('@ohif/core', () => ({
  ...jest.requireActual('../../../../platform/core/src/classes/CommandsManager'),
  ...jest.requireActual('../../../../platform/core/src/services/DicomMetadataStore'),
  useSystem: () => mockSystem,
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@ohif/ui-next', () => ({
  DropdownMenuContent: ({ children }) => children,
  DropdownMenuItem: () => null,
  DropdownMenuLabel: () => null,
  DropdownMenuSeparator: () => null,
  Icons: { Add: () => null, Delete: () => null, Rename: () => null, Series: () => null },
  useSegmentationExpanded: () => undefined,
  useSegmentationTableContext: () => ({
    activeSegmentation: { segmentationId: 'seg', editable: true },
    activeSegmentationId: 'seg',
    segmentationRepresentationTypes: ['Labelmap'],
  }),
}));

/** The promises of a click: the item discards them, so a rejected one is an unhandled error. */
let mockActions: { storeSegmentation: (id: string, modality?: string) => Promise<unknown> };
jest.mock('../components/ExportSegmentationSubMenuItem', () => ({
  ExportSegmentationSubMenuItem: ({ actions }) => {
    mockActions = actions;
    return null;
  },
}));

const show = jest.fn();
const servicesManager = {
  services: { uiNotificationService: { show }, uiDialogService: { hide: jest.fn() } },
} as unknown as AppTypes.ServicesManager;

/** Shows the menu, with this command behind Save. */
function openMenu(saveSegmentation: (options: { modality: string }) => unknown) {
  const commandsManager = new CommandsManager();
  commandsManager.createContext('CORNERSTONE');
  commandsManager.registerCommand('CORNERSTONE', 'saveSegmentation', {
    commandFn: saveSegmentation,
  });
  mockSystem.commandsManager = commandsManager;
  render(createElement(CustomDropdownMenuContent));
  return commandsManager;
}

let logged: jest.SpyInstance;
beforeEach(() => {
  show.mockClear();
  logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => logged.mockRestore());

it.each(['SEG', 'RTSTRUCT'])(
  'a refused %s save ends in the menu, after its own message',
  async modality => {
    const refusal = new Error(`Nothing was saved. This ${modality} has a conflict.`);
    const commandsManager = openMenu(() => {
      const saving = createReportAsync({
        servicesManager,
        getReport: () => Promise.reject(refusal),
      });
      // If the menu drops it, the checks below fail. Without this it would end the whole Jest run.
      saving.catch(() => undefined);
      return saving;
    });

    await expect(mockActions.storeSegmentation('seg', modality)).resolves.toBeUndefined();

    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(expect.any(String), refusal);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: refusal.message })
    );
    // Other callers of the command still get the refusal.
    await expect(commandsManager.runCommand('saveSegmentation')).rejects.toBe(refusal);
  }
);

it('leaves an error before the save starts to the application', async () => {
  const mistake = new TypeError('not a save');
  openMenu(() => {
    throw mistake;
  });

  await expect(mockActions.storeSegmentation('seg')).rejects.toBe(mistake);

  expect(show).not.toHaveBeenCalled();
  expect(logged).not.toHaveBeenCalled();
});
