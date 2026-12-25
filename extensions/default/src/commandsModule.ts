import { Types, DicomMetadataStore } from '@ohif/core';
import { createReportStore } from './Actions/createReportStore';
import { ContextMenuController } from './CustomizableContextMenu';
import DicomTagBrowser from './DicomTagBrowser/DicomTagBrowser';
import { layerCommands } from './utils/layerCommands';
import { ContextMenuProps } from './CustomizableContextMenu/types';
import { NavigateHistory } from './types/commandModuleTypes';
import { history } from '@ohif/app';
import requestDisplaySetCreationForStudy from './Panels/requestDisplaySetCreationForStudy';
import promptSaveReport from './utils/promptSaveReport';
import clearMeasurements from './utils/clearMeasurements';

export type HangingProtocolParams = {
  protocolId?: string;
  stageIndex?: number;
  activeStudyUID?: string;
  stageId?: string;
  StudyInstanceUID?: string;
  reset?: boolean;
  restoreCachedLayout?: boolean;
};

export type UpdateViewportDisplaySetParams = {
  direction: number;
  excludeNonImageModalities?: boolean;
};

const commandsModule = ({
  servicesManager,
  commandsManager,
  extensionManager,
}: Types.Extensions.ExtensionParams) => {
  const {
    customizationService,
    measurementService,
    hangingProtocolService,
    uiNotificationService,
    viewportGridService,
    displaySetService,
    multiMonitorService,
  } = servicesManager.services;

  // Define a context menu controller for use with any context menus
  const contextMenuController = new ContextMenuController(servicesManager, commandsManager);

  function applyProtocol(apply: () => void) {
    try {
      apply();
      return true;
    } catch (error) {
      console.error(error);
      uiNotificationService.show({
        title: 'Apply Hanging Protocol',
        message: 'The hanging protocol could not be applied.',
        type: 'error',
        duration: 3000,
      });
      return false;
    }
  }

  /**
   * The row that Previous and Next went to. A parametric map and a loaded SEG,
   * RTSTRUCT or SR show over their images, so what a viewport shows does not say
   * at which of those rows the reader is.
   */
  let lastStep:
    | { viewportId: string; displaySetInstanceUID: string; openedBefore?: string }
    | undefined;

  function getCurrentRow(viewportId: string): string | undefined {
    const shown = viewportGridService.get(viewportId);
    if (lastStep?.viewportId === viewportId) {
      const { displaySetInstanceUID: id, openedBefore } = lastStep;
      const isShown =
        shown?.layers?.some(layer => layer.displaySetId === id) ||
        (shown?.display?.collections?.[id] ?? 'hide') !== 'hide';
      const hasOpenedSince = shown?.opened && shown.opened !== openedBefore;
      if (
        viewportGridService.getLoadState(viewportId)?.displaySetId === id ||
        (isShown && !hasOpenedSince)
      ) {
        return id;
      }
    }
    return shown?.opened ?? shown?.source;
  }

  const actions = {
    ...layerCommands(servicesManager.services),

    /**
     * Runs a command in multi-monitor mode.  No-op if not multi-monitor.
     */
    multimonitor: async options => {
      const { screenDelta, StudyInstanceUID, commands, hashParams } = options;
      if (multiMonitorService.numberOfScreens < 2) {
        return options.fallback?.(options);
      }

      const newWindow = await multiMonitorService.launchWindow(
        StudyInstanceUID,
        screenDelta,
        hashParams
      );

      // Only run commands if we successfully got a window with a commands manager
      if (newWindow && commands) {
        // Todo: fix this properly, but it takes time for the new window to load
        // and then the commandsManager is available for it
        setTimeout(() => {
          multiMonitorService.run(screenDelta, commands, options);
        }, 1000);
      }
    },

    /** Displays a prompt and then save the report if relevant */
    promptSaveReport: props => {
      const { StudyInstanceUID } = props;
      return promptSaveReport({ servicesManager, commandsManager, extensionManager }, props, {
        data: { StudyInstanceUID },
      });
    },

    /**
     * Ensures that the specified study is available for display
     * Then, if commands is specified, runs the given commands list/instance
     */
    loadStudy: async options => {
      const { StudyInstanceUID } = options;
      const loaded = displaySetService
        .getActiveDisplaySets()
        .some(ds => ds.StudyInstanceUID === StudyInstanceUID);
      if (!loaded) {
        const [dataSource] = extensionManager.getActiveDataSource();
        await requestDisplaySetCreationForStudy(dataSource, displaySetService, StudyInstanceUID);
      }
      // Expanding a prior in the study browser can populate the catalog
      // without adding that study to the protocol's list of candidates.
      const study = DicomMetadataStore.getStudy(StudyInstanceUID);
      if (study) {
        hangingProtocolService.addStudy(study);
      }
    },

    /**
     * Show the context menu.
     * @param options.menuId defines the menu name to lookup, from customizationService
     * @param options.defaultMenu contains the default menu set to use
     * @param options.element is the element to show the menu within
     * @param options.event is the event that caused the context menu
     * @param options.selectorProps is the set of selection properties to use
     */
    showContextMenu: (options: ContextMenuProps) => {
      const {
        menuCustomizationId,
        element,
        event,
        selectorProps,
        defaultPointsPosition = [],
      } = options;

      const optionsToUse = { ...options };

      if (menuCustomizationId) {
        Object.assign(optionsToUse, customizationService.getCustomization(menuCustomizationId));
      }

      // TODO - make the selectorProps richer by including the study metadata and display set.
      const { protocol, stage } = hangingProtocolService.getActiveProtocol();
      optionsToUse.selectorProps = {
        event,
        protocol,
        stage,
        ...selectorProps,
      };

      contextMenuController.showContextMenu(optionsToUse, element, defaultPointsPosition);
    },

    /** Close a context menu currently displayed */
    closeContextMenu: () => {
      contextMenuController.closeContextMenu();
    },

    displayNotification: ({ text, title, type }) => {
      uiNotificationService.show({
        title: title,
        message: text,
        type: type,
      });
    },

    clearMeasurements: options =>
      clearMeasurements({ servicesManager, commandsManager }, options.measurementFilter),

    setHangingProtocol: ({
      protocolId,
      activeStudyUID,
      StudyInstanceUID,
      stageIndex,
      stageId,
      reset,
      restoreCachedLayout,
    }: HangingProtocolParams) =>
      applyProtocol(() =>
        hangingProtocolService.setProtocol(protocolId, {
          activeStudyUID: activeStudyUID || StudyInstanceUID,
          stageIndex,
          stageId,
          reset,
          restoreCachedLayout,
        })
      ),

    toggleHangingProtocol: ({ protocolId, stageIndex }: HangingProtocolParams) =>
      applyProtocol(() => hangingProtocolService.toggleProtocol(protocolId, stageIndex)),

    deltaStage: ({ direction }: { direction: 1 | -1 }) =>
      applyProtocol(() => {
        if (!hangingProtocolService.changeStage(direction)) {
          uiNotificationService.show({
            title: 'Change Stage',
            message: 'The hanging protocol has no more applicable stages',
            type: 'info',
            duration: 3000,
          });
        }
      }),

    /**
     * Changes the viewport grid layout in terms of the MxN layout.
     */
    setViewportGridLayout: ({ numRows, numCols, isHangingProtocolLayout = false }) => {
      const { protocol } = hangingProtocolService.getActiveProtocol();
      const onLayoutChange = protocol.callbacks?.onLayoutChange;
      if (commandsManager.run(onLayoutChange, { numRows, numCols }) === false) {
        // Don't apply the layout if the run command returns false
        return;
      }

      viewportGridService.resizeLayout({ numRows, numCols, isHangingProtocolLayout });
    },

    toggleOneUp() {
      viewportGridService.toggleOneUp(() => commandsManager.runCommand('resetCrosshairs'));
    },

    /**
     * Exposes the browser history navigation used by OHIF. This command can be used to either replace or
     * push a new entry into the browser history. For example, the following will replace the current
     * browser history entry with the specified relative URL which changes the study displayed to the
     * study with study instance UID 1.2.3. Note that as a result of using `options.replace = true`, the
     * page prior to invoking this command cannot be returned to via the browser back button.
     *
     * navigateHistory({
     *   to: 'viewer?StudyInstanceUIDs=1.2.3',
     *   options: { replace: true },
     * });
     *
     * @param historyArgs - arguments for the history function;
     *                      the `to` property is the URL;
     *                      the `options.replace` is a boolean indicating if the current browser history entry
     *                      should be replaced or a new entry pushed onto the history (stack); the default value
     *                      for `replace` is false
     */
    navigateHistory(historyArgs: NavigateHistory) {
      history.navigate(historyArgs.to, historyArgs.options);
    },

    openDICOMTagViewer({ displaySetInstanceUID }: { displaySetInstanceUID?: string }) {
      const activeId = viewportGridService.getActiveViewportId();
      const shown = activeId ? viewportGridService.get(activeId) : undefined;
      const displaySets = displaySetService.getDisplaySets();
      const candidates = [displaySetInstanceUID, shown?.opened, shown?.source];
      const defaultDisplaySetInstanceUID =
        candidates.find(id => id && displaySets.some(set => set.displaySetInstanceUID === id)) ??
        displaySets[0]?.displaySetInstanceUID;

      servicesManager.services.uiModalService.show({
        content: DicomTagBrowser,
        contentProps: {
          displaySets,
          displaySetInstanceUID: defaultDisplaySetInstanceUID,
        },
        title: 'DICOM Tag Browser',
        containerClassName: 'max-w-3xl',
      });
    },

    /**
     * Toggle viewport overlay (the information panel shown on the four corners
     * of the viewport)
     * @see ViewportOverlay and CustomizableViewportOverlay components
     */
    toggleOverlays: () => {
      const overlays = document.getElementsByClassName('viewport-overlay');
      for (let i = 0; i < overlays.length; i++) {
        overlays.item(i).classList.toggle('hidden');
      }
    },

    scrollActiveThumbnailIntoView: () => {
      const activeDisplaySetInstanceUID = getCurrentRow(viewportGridService.getActiveViewportId());

      if (!activeDisplaySetInstanceUID) {
        return;
      }

      const thumbnailList = document.querySelector('#ohif-thumbnail-list');

      if (!thumbnailList) {
        return;
      }

      const thumbnail = document.getElementById(`thumbnail-${activeDisplaySetInstanceUID}`);

      if (!thumbnail) {
        return;
      }

      thumbnail.scrollIntoView({ behavior: 'smooth' });
    },

    updateViewportDisplaySet: ({
      direction,
      excludeNonImageModalities,
    }: UpdateViewportDisplaySetParams) => {
      const nonImageModalities = ['SR', 'SEG', 'SM', 'RTSTRUCT', 'RTPLAN', 'RTDOSE'];

      const currentDisplaySets = displaySetService.getActiveDisplaySets();
      const activeViewportId = viewportGridService.getActiveViewportId();
      const current = getCurrentRow(activeViewportId);
      const activeDisplaySetIndex = currentDisplaySets.findIndex(
        ds => ds.displaySetInstanceUID === current
      );
      if (!direction || !activeViewportId) {
        return;
      }

      let displaySetIndexToShow: number;

      for (
        displaySetIndexToShow = activeDisplaySetIndex + direction;
        displaySetIndexToShow > -1 && displaySetIndexToShow < currentDisplaySets.length;
        displaySetIndexToShow += direction
      ) {
        const nextDisplaySet = currentDisplaySets[displaySetIndexToShow];
        if (nextDisplaySet.madeInClient) {
          continue;
        }
        if (!excludeNonImageModalities || !nonImageModalities.includes(nextDisplaySet.Modality)) {
          break;
        }
      }

      if (displaySetIndexToShow < 0 || displaySetIndexToShow >= currentDisplaySets.length) {
        return;
      }

      const { displaySetInstanceUID } = currentDisplaySets[displaySetIndexToShow];

      lastStep = {
        viewportId: activeViewportId,
        displaySetInstanceUID,
        openedBefore: viewportGridService.get(activeViewportId)?.opened,
      };
      return viewportGridService.open(activeViewportId, displaySetInstanceUID).then(result => {
        if (result.status === 'opened') {
          requestAnimationFrame(() => actions.scrollActiveThumbnailIntoView());
        }
      });
    },

    createStoreFunction: options => createReportStore(extensionManager, options),

    /**
     * Launches a workflow (mode) for a study from the worklist. This is the
     * default `workList.onStudyDoubleClick` command.
     *
     * @param study - the StudyRow the action applies to
     * @param workflows - the workflows applicable to the study, in menu order;
     *   each has `id`, `displayName`, `isDefault` and `launchWithStudy(study)`
     * @param defaultWorkflow - the user's default workflow when it applies to
     *   the study
     * @param workflowId - command option to force a specific workflow (mode id)
     *   instead of the default/first applicable one
     */
    launchDefaultMode: ({ study, workflows = [], defaultWorkflow, workflowId }) => {
      const workflow = workflowId
        ? workflows.find(w => w.id === workflowId)
        : (defaultWorkflow ?? workflows[0]);
      if (!workflow) {
        console.warn(
          workflowId
            ? `launchDefaultMode: workflow '${workflowId}' is not applicable to the study`
            : 'launchDefaultMode: no workflow is applicable to the study'
        );
        return;
      }
      workflow.launchWithStudy(study);
    },
  };

  const definitions = {
    multimonitor: actions.multimonitor,
    promptSaveReport: actions.promptSaveReport,
    loadStudy: actions.loadStudy,
    showContextMenu: actions.showContextMenu,
    closeContextMenu: actions.closeContextMenu,
    clearMeasurements: actions.clearMeasurements,
    displayNotification: actions.displayNotification,
    setHangingProtocol: actions.setHangingProtocol,
    toggleHangingProtocol: actions.toggleHangingProtocol,
    navigateHistory: actions.navigateHistory,
    nextStage: {
      commandFn: actions.deltaStage,
      options: { direction: 1 },
    },
    previousStage: {
      commandFn: actions.deltaStage,
      options: { direction: -1 },
    },
    setViewportGridLayout: actions.setViewportGridLayout,
    toggleOneUp: actions.toggleOneUp,
    openDICOMTagViewer: actions.openDICOMTagViewer,
    updateViewportDisplaySet: actions.updateViewportDisplaySet,
    scrollActiveThumbnailIntoView: actions.scrollActiveThumbnailIntoView,
    addDisplaySetAsLayer: actions.addDisplaySetAsLayer,
    removeDisplaySetLayer: actions.removeDisplaySetLayer,
    createStoreFunction: actions.createStoreFunction,
    launchDefaultMode: {
      commandFn: actions.launchDefaultMode,
      context: 'WORKLIST',
    },
  };

  return {
    actions,
    definitions,
    defaultContext: 'DEFAULT',
  } satisfies Types.Extensions.CommandsModule;
};

export default commandsModule;
