jest.mock(
  '@ohif/core',
  () => ({ Types: {}, DicomMetadataStore: { getStudy: jest.fn() }, utils: {} }),
  {
    virtual: true,
  }
);
jest.mock('@ohif/app', () => ({ history: {} }), { virtual: true });
jest.mock('../utils/dicomWriter', () => ({
  datasetToDicomBlob: jest.fn(),
  setNonEnumerableInstanceProperty: jest.fn(),
}));
jest.mock('../utils/registerNaturalizedDatasetForLocalWadouri', () => ({
  registerNaturalizedDatasetsForLocalWadouri: jest.fn(),
}));
jest.mock('../utils/registerStoredInstanceImageId', () => ({
  registerStoredInstanceImageId: jest.fn(),
  registerStoredInstanceImageIds: jest.fn(),
}));
jest.mock('../CustomizableContextMenu', () => ({ ContextMenuController: class {} }));
jest.mock('../DicomTagBrowser/DicomTagBrowser', () => ({ __esModule: true, default: class {} }));
jest.mock('../Panels/requestDisplaySetCreationForStudy', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('../utils/promptSaveReport', () => ({ __esModule: true, default: jest.fn() }));

import { DicomMetadataStore } from '@ohif/core';
import commandsModule from '../commandsModule';

/**
 * Build the commands module with services stubbed enough that the two layout
 * commands complete their happy path. `onLayoutChange` lets a test install a
 * grid-change veto callback on the active protocol.
 */
function makeCommandsModule({ onLayoutChange }: { onLayoutChange?: () => unknown } = {}) {
  const noop = () => undefined;
  const services = {
    customizationService: { getCustomization: noop },
    measurementService: {},
    hangingProtocolService: {
      // setViewportGridLayout reads the active protocol's onLayoutChange callback.
      getActiveProtocol: () => ({ protocol: { callbacks: { onLayoutChange } } }),
      setProtocol: jest.fn(),
      addStudy: jest.fn(),
      createViewportMatcher: jest.fn(() => jest.fn()),
      changeStage: jest.fn(),
      toggleProtocol: jest.fn(),
    },
    uiNotificationService: { show: noop },
    viewportGridService: {
      getLayoutState: () => ({ layout: { numRows: 1, numCols: 1 }, viewports: new Map() }),
      resizeLayout: jest.fn(),
      toggleOneUp: jest.fn(),
      restoreLayout: jest.fn(),
    },
    displaySetService: { getActiveDisplaySets: () => [] },
    multiMonitorService: {},
  };
  // Run function-valued commands (the onLayoutChange callback) so a veto is
  // observable; ignore string command ids used elsewhere.
  const commandsManager = {
    run: (cmd: unknown, options: unknown) => (typeof cmd === 'function' ? cmd(options) : undefined),
    runCommand: jest.fn(),
  };
  const extensionManager = { getActiveDataSource: () => [] };
  const { actions } = commandsModule({
    servicesManager: { services },
    commandsManager,
    extensionManager,
  } as any);
  return { actions, services, commandsManager };
}

describe('layout commands', () => {
  it('can hang a prior that the study browser has already expanded', async () => {
    const { actions, services } = makeCommandsModule();
    const study = { StudyInstanceUID: 'prior' };
    jest.mocked(DicomMetadataStore.getStudy).mockReturnValueOnce(study as never);
    services.displaySetService.getActiveDisplaySets = () => [study];
    await actions.loadStudy({ StudyInstanceUID: 'prior' });
    expect(services.hangingProtocolService.addStudy).toHaveBeenCalledWith(study);
  });

  it.each([false, true])(
    'matches extra cells after the protocol permits the change (active protocol %s)',
    isHangingProtocolLayout => {
      const { actions, services } = makeCommandsModule();
      actions.setViewportGridLayout({ numRows: 1, numCols: 2, isHangingProtocolLayout });
      const { createViewportMatcher } = services.hangingProtocolService;
      expect(createViewportMatcher).toHaveBeenCalledWith({
        useActiveProtocol: isHangingProtocolLayout,
      });
      expect(services.viewportGridService.resizeLayout).toHaveBeenCalledWith(
        expect.objectContaining({
          numRows: 1,
          numCols: 2,
          isHangingProtocolLayout,
          createViewport: createViewportMatcher.mock.results[0].value,
        })
      );
    }
  );

  it('keeps one-up intact when the protocol vetoes the layout change', () => {
    const { actions, services } = makeCommandsModule({ onLayoutChange: () => false });
    actions.setViewportGridLayout({ numRows: 2, numCols: 2 });
    expect(services.viewportGridService.resizeLayout).not.toHaveBeenCalled();
    expect(services.hangingProtocolService.createViewportMatcher).not.toHaveBeenCalled();
    expect(services.viewportGridService.toggleOneUp).not.toHaveBeenCalled();
  });

  it('resets crosshairs only once the restored layout is ready', () => {
    const { actions, services, commandsManager } = makeCommandsModule();
    actions.toggleOneUp();
    expect(commandsManager.runCommand).not.toHaveBeenCalled();
    const [[ready]] = services.viewportGridService.toggleOneUp.mock.calls;
    ready();
    expect(commandsManager.runCommand).toHaveBeenCalledWith('resetCrosshairs');
  });

  it('passes the selected study and stage through to protocol navigation', () => {
    const { actions, services } = makeCommandsModule();
    expect(
      actions.setHangingProtocol({
        protocolId: 'second',
        StudyInstanceUID: 'study',
        stageIndex: 1,
        restoreCachedLayout: false,
      })
    ).toBe(true);
    expect(services.hangingProtocolService.setProtocol).toHaveBeenCalledWith(
      'second',
      expect.objectContaining({
        activeStudyUID: 'study',
        stageIndex: 1,
        restoreCachedLayout: false,
      })
    );
    expect(services.viewportGridService.restoreLayout).not.toHaveBeenCalled();
    actions.toggleHangingProtocol({ protocolId: 'other', stageIndex: 0 });
    expect(services.hangingProtocolService.toggleProtocol).toHaveBeenCalledWith('other', 0);
    actions.deltaStage({ direction: -1 });
    expect(services.hangingProtocolService.changeStage).toHaveBeenCalledWith(-1);
  });
});
