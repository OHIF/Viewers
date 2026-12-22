import { id } from './id';
import initWorkflowSteps from './initWorkflowSteps';
import { KINETIC_ANALYSIS_STEP_ID } from './getWorkflowSettings';
import initToolGroups from './initToolGroups';
import toolbarButtons from './toolbarButtons';

const extensionDependencies = {
  '@ohif/extension-default': '3.7.0-beta.76',
  '@ohif/extension-cornerstone': '3.7.0-beta.76',
  '@ohif/extension-cornerstone-dynamic-volume': '3.7.0-beta.76',
  '@ohif/extension-cornerstone-dicom-seg': '3.7.0-beta.76',
  '@ohif/extension-tmtv': '3.7.0-beta.76',
};

const ohif = {
  layout: '@ohif/extension-default.layoutTemplateModule.viewerLayout',
  defaultSopClassHandler: '@ohif/extension-default.sopClassHandlerModule.image',
  chartSopClassHandler: '@ohif/extension-default.sopClassHandlerModule.chart',
  hangingProtocol: '@ohif/extension-default.hangingProtocolModule.default',
  leftPanel: '@ohif/extension-default.panelModule.seriesList',
  chartViewport: '@ohif/extension-default.viewportModule.chartViewport',
};

const dynamicVolume = {
  leftPanel: '@ohif/extension-cornerstone-dynamic-volume.panelModule.dynamic-volume',
};

const cornerstone = {
  viewport: '@ohif/extension-cornerstone.viewportModule.cornerstone',
  activeViewportWindowLevel: '@ohif/extension-cornerstone.panelModule.activeViewportWindowLevel',
};

/** The frame rate that the 4D series plays at once it has loaded. */
const AUTO_PLAY_FRAME_RATE = 24;

function modeFactory({ modeConfiguration }) {
  // What the mode subscribes to on enter, dropped on exit.
  let unsubscriptions: Array<() => void> = [];

  return {
    id,
    routeName: 'dynamic-volume',
    displayName: 'Preclinical 4D',
    onModeEnter: ({ servicesManager, extensionManager, commandsManager }: withAppTypes) => {
      const {
        toolbarService,
        cornerstoneViewportService,
        toolGroupService,
        customizationService,
        viewportGridService,
        workflowStepsService,
      } = servicesManager.services;

      const utilityModule = extensionManager.getModuleEntry(
        '@ohif/extension-cornerstone.utilityModule.tools'
      ) as {
        exports: {
          toolNames: Record<string, string>;
          Enums: Record<string, Record<string, unknown>>;
          getReferenceLineColor: (viewportId: string) => string;
        };
      };

      const { toolNames, Enums, getReferenceLineColor } = utilityModule.exports;

      initToolGroups({
        toolNames,
        Enums,
        toolGroupService,
        commandsManager,
        getReferenceLineColor,
      });
      toolGroupService.createToolGroupAndAddTools(
        'volume3d',
        customizationService.getCustomization('cornerstone.orientationControllerTools')
      );

      toolbarService.register(toolbarButtons);

      toolbarService.updateSection(toolbarService.sections.secondary, ['ProgressDropdown']);

      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.topLeft, [
        'orientationMenu',
        'dataOverlayMenu',
      ]);

      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.bottomMiddle, [
        'AdvancedRenderingControls',
      ]);

      toolbarService.updateSection('AdvancedRenderingControls', [
        'windowLevelMenuEmbedded',
        'voiManualControlMenu',
        'Colorbar',
        'opacityMenu',
        'thresholdMenu',
      ]);

      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.topRight, [
        'findingsBadge',
        'trackingStatus',
        'navigationComponent',
      ]);

      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.bottomLeft, [
        'windowLevelMenu',
      ]);

      // the primary button section is created in the workflow steps
      // specific to the step
      customizationService.setCustomizations({
        'panelSegmentation.tableMode': {
          $set: 'expanded',
        },
        'panelSegmentation.onSegmentationAdd': {
          $set: () => {
            commandsManager.run('createNewLabelMapForDynamicVolume');
          },
        },
        'panelSegmentation.showAddSegment': {
          $set: false,
        },
      });

      // Plays the 4D series once, when the active pane first shows it, after
      // every dimension group of it has loaded: a group that has not loaded
      // draws nothing. Preserve the selected time point during the load.
      const { unsubscribe } = cornerstoneViewportService.subscribe(
        cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
        ({ viewportId, displaySets }) => {
          const activeViewportId = viewportGridService.getActiveViewportId();
          const dynamicDisplaySet = displaySets?.find(
            displaySet => (displaySet as { isDynamicVolume?: boolean }).isDynamicVolume
          );
          if (!activeViewportId || viewportId !== activeViewportId || !dynamicDisplaySet) {
            return;
          }
          unsubscribe();
          commandsManager.run('playDynamicVolumeWhenLoaded', {
            displaySet: dynamicDisplaySet,
            frameRate: AUTO_PLAY_FRAME_RATE,
          });
        }
      );
      unsubscriptions.push(unsubscribe);

      // The chart of the segmentations shows in a pane of the Kinetic Analysis
      // stage, which the step applies after its onEnter: fill it once the
      // stage shows.
      const { unsubscribe: unsubscribeStep } = workflowStepsService.subscribe(
        workflowStepsService.EVENTS.ACTIVE_STEP_CHANGED,
        () => {
          if (workflowStepsService.activeWorkflowStep?.id === KINETIC_ANALYSIS_STEP_ID) {
            commandsManager.run('showSegmentationsChart');
          }
        }
      );
      unsubscriptions.push(unsubscribeStep);
    },
    onSetupRouteComplete: ({ servicesManager }: withAppTypes) => {
      // This needs to run after hanging protocol matching process because
      // it may change the protocol/stage based on workflow stage settings
      initWorkflowSteps({ servicesManager });
    },
    // The services tear their own state down on mode exit; the mode drops
    // what it subscribed to.
    onModeExit: () => {
      unsubscriptions.forEach(unsubscribe => unsubscribe());
      unsubscriptions = [];
    },
    get validationTags() {
      return {
        study: [],
        series: [],
      };
    },
    isValidMode: ({ modalities, study }) => {
      // Todo: we need to find a better way to validate the mode
      return {
        valid: study.mrn === 'M1',
        description: 'This mode is only available for 4D PET/CT studies.',
      };
    },

    /**
     * Mode Routes are used to define the mode's behavior. A list of Mode Route
     * that includes the mode's path and the layout to be used. The layout will
     * include the components that are used in the layout. For instance, if the
     * default layoutTemplate is used (id: '@ohif/extension-default.layoutTemplateModule.viewerLayout')
     * it will include the leftPanels, rightPanels, and viewports. However, if
     * you define another layoutTemplate that includes a Footer for instance,
     * you should provide the Footer component here too. Note: We use Strings
     * to reference the component's ID as they are registered in the internal
     * ExtensionManager. The template for the string is:
     * `${extensionId}.{moduleType}.${componentId}`.
     */
    routes: [
      {
        path: 'preclinical-4d',
        layoutTemplate: ({ location, servicesManager }) => {
          return {
            id: ohif.layout,
            props: {
              leftPanels: [[dynamicVolume.leftPanel, cornerstone.activeViewportWindowLevel]],
              leftPanelResizable: true,
              rightPanels: [],
              rightPanelResizable: true,
              rightPanelClosed: true,
              viewports: [
                {
                  namespace: cornerstone.viewport,
                  displaySetsToDisplay: [ohif.defaultSopClassHandler],
                },
                {
                  namespace: ohif.chartViewport,
                  displaySetsToDisplay: [ohif.chartSopClassHandler],
                },
              ],
            },
          };
        },
      },
    ],
    extensions: extensionDependencies,
    // Default protocol gets self-registered by default in the init
    hangingProtocol: 'default4D',
    // Order is important in sop class handlers when two handlers both use
    // the same sop class under different situations.  In that case, the more
    // general handler needs to come last.  For this case, the dicomvideo must
    // come first to remove video transfer syntax before ohif uses images
    sopClassHandlers: [ohif.chartSopClassHandler, ohif.defaultSopClassHandler],
  };
}

const mode = {
  id,
  modeFactory,
  extensionDependencies,
};

export default mode;
