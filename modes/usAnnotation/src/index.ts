import i18n from 'i18next';
import { pleuraBLinePercentageOverlayItem } from '@ohif/extension-ultrasound-pleura-bline';
import { id } from './id';
import initToolGroups from './initToolGroups';
import toolbarButtons from './toolbarButtons';

const ohif = {
  layout: '@ohif/extension-default.layoutTemplateModule.viewerLayout',
  sopClassHandler: '@ohif/extension-default.sopClassHandlerModule.image',
  wsiSopClassHandler:
    '@ohif/extension-cornerstone.sopClassHandlerModule.DicomMicroscopySopClassHandler',
};

const cornerstone = {
  segmentation: '@ohif/extension-cornerstone.panelModule.panelSegmentation',
  viewport: '@ohif/extension-cornerstone.viewportModule.cornerstone',
};

const tracked = {
  measurements: '@ohif/extension-measurement-tracking.panelModule.trackedMeasurements',
  thumbnailList: '@ohif/extension-measurement-tracking.panelModule.seriesList',
};

const dicomsr = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-sr.sopClassHandlerModule.dicom-sr',
  sopClassHandler3D: '@ohif/extension-cornerstone-dicom-sr.sopClassHandlerModule.dicom-sr-3d',
  viewport: '@ohif/extension-cornerstone-dicom-sr.viewportModule.dicom-sr',
};

const dicomvideo = {
  sopClassHandler: '@ohif/extension-dicom-video.sopClassHandlerModule.dicom-video',
};

const dicompdf = {
  sopClassHandler: '@ohif/extension-dicom-pdf.sopClassHandlerModule.dicom-pdf',
  viewport: '@ohif/extension-dicom-pdf.viewportModule.dicom-pdf',
};

const dicomSeg = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-seg.sopClassHandlerModule.dicom-seg',
};

const dicomPmap = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-pmap.sopClassHandlerModule.dicom-pmap',
};

const dicomRT = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-rt.sopClassHandlerModule.dicom-rt',
};

const usAnnotation = {
  panel: '@ohif/extension-ultrasound-pleura-bline.panelModule.USAnnotationPanel',
};

/** The app settings that the mode changes on enter, as they were, for its exit. */
let settingsSaved: Pick<AppTypes.Config, 'measurementTrackingMode'> = {};

const extensionDependencies = {
  // Can derive the versions at least process.env.from npm_package_version
  '@ohif/extension-default': '^3.0.0',
  '@ohif/extension-cornerstone': '^3.0.0',
  '@ohif/extension-measurement-tracking': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-sr': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-seg': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-pmap': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-rt': '^3.0.0',
  '@ohif/extension-dicom-pdf': '^3.0.1',
  '@ohif/extension-dicom-video': '^3.0.1',
  '@ohif/extension-ultrasound-pleura-bline': '^3.0.0',
};

function modeFactory({ modeConfiguration }) {
  return {
    // TODO: We're using this as a route segment
    // We should not be.
    id,
    routeName: 'usAnnotation',
    displayName: i18n.t('US Pleura B-line Annotations'),
    /**
     * Lifecycle hooks
     */
    onModeEnter: function ({
      servicesManager,
      extensionManager,
      commandsManager,
      appConfig,
    }: withAppTypes<{ appConfig: AppTypes.Config }>) {
      settingsSaved = {
        measurementTrackingMode: appConfig?.measurementTrackingMode,
      };
      appConfig.measurementTrackingMode = 'simplified';
      const { toolbarService, toolGroupService, customizationService } = servicesManager.services;

      // Init the default, MPR and 3D tool groups
      initToolGroups(extensionManager, toolGroupService, commandsManager);
      // The orientation cube of the 3D viewports: tools by mode, as a tool group takes them.
      toolGroupService.addToolsToToolGroup(
        'volume3d',
        customizationService.getCustomization('cornerstone.orientationControllerTools')
      );

      toolbarService.register(toolbarButtons);
      toolbarService.updateSection(toolbarService.sections.primary, [
        'MeasurementTools',
        'Zoom',
        'Pan',
        'TrackballRotate',
        'WindowLevel',
        'Capture',
        'Layout',
        'Crosshairs',
        'MoreTools',
      ]);

      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.topLeft, [
        'orientationMenu',
        'dataOverlayMenu',
      ]);

      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.bottomMiddle, [
        'AdvancedRenderingControls',
      ]);

      // A button list shows the section named by its own id.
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

      toolbarService.updateSection('MeasurementTools', [
        'Length',
        'Bidirectional',
        'ArrowAnnotate',
        'EllipticalROI',
        'RectangleROI',
        'CircleROI',
        'PlanarFreehandROI',
        'SplineROI',
        'LivewireContour',
      ]);

      toolbarService.updateSection('MoreTools', [
        'Reset',
        'rotate-right',
        'flipHorizontal',
        'ImageSliceSync',
        'ReferenceLines',
        'ImageOverlayViewer',
        'StackScroll',
        'invert',
        'Probe',
        'Cine',
        'Angle',
        'CobbAngle',
        'Magnify',
        'CalibrationLine',
        'TagBrowser',
        'AdvancedMagnify',
        'UltrasoundDirectionalTool',
        'UltrasoundPleuraBLineTool',
        'WindowLevelRegion',
      ]);

      customizationService.setCustomizations({
        'panelSegmentation.disableEditing': {
          $set: true,
        },
        autoCineModalities: {
          $set: [],
        },
        'ohif.hotkeyBindings': {
          // E belongs to pleura deletion here. The segmentation eraser is disabled.
          $apply: bindings => [
            ...bindings.filter(
              binding =>
                binding.commandName !== 'setToolActive' ||
                binding.commandOptions?.toolName !== 'CircularEraser'
            ),
            {
              commandName: 'switchUSAnnotationToPleuraLine',
              label: 'Add new pleura line',
              keys: ['w'],
            },
            {
              commandName: 'switchUSAnnotationToBLine',
              label: 'Add new B-line',
              keys: ['s'],
            },
            {
              commandName: 'deleteLastPleuraAnnotation',
              label: 'Delete last pleura line',
              keys: ['e'],
            },
            {
              commandName: 'deleteLastBLineAnnotation',
              label: 'Delete last B-line',
              keys: ['d'],
            },
            {
              commandName: 'toggleDisplayFanAnnotation',
              label: 'Toggle overlay',
              keys: ['o'],
            },
          ],
        },
        measurementsContextMenu: {
          inheritsFrom: 'ohif.contextMenu',
          menus: [
            // Get the items from the UI Customization for the menu name (and have a custom name)
            {
              id: 'forExistingMeasurement',
              selector: ({ nearbyToolData }) => !!nearbyToolData,
              items: [
                {
                  label: 'Delete annotation',
                  commands: 'removeMeasurement',
                },
              ],
            },
          ],
        },
        // The B-line/pleura percentage of each viewport, on its ultrasound images.
        'viewportOverlay.topLeft': [pleuraBLinePercentageOverlayItem],
      });
    },
    onModeExit: ({ appConfig }: withAppTypes<{ appConfig: AppTypes.Config }>) => {
      appConfig.measurementTrackingMode = settingsSaved.measurementTrackingMode;
    },
    validationTags: {
      study: [],
      series: [],
    },

    isValidMode: function ({ modalities }) {
      const modalities_list = modalities.split('\\');

      return {
        valid: modalities_list.includes('US'),
        description: 'Pleura b-lines annotation mode when the study involves US modality series',
      };
    },
    routes: [
      {
        path: 'longitudinal',
        layoutTemplate: () => {
          return {
            id: ohif.layout,
            props: {
              leftPanels: [tracked.thumbnailList],
              leftPanelResizable: true,
              rightPanels: [usAnnotation.panel, cornerstone.segmentation, tracked.measurements],
              rightPanelResizable: true,
              // A SEG, an RTSTRUCT, a parametric map and a measurement SR open
              // on the images they reference, in the Cornerstone viewport; a
              // text SR and a document have viewports of their own.
              viewports: [
                {
                  namespace: cornerstone.viewport,
                  displaySetsToDisplay: [
                    ohif.sopClassHandler,
                    dicomvideo.sopClassHandler,
                    ohif.wsiSopClassHandler,
                  ],
                },
                {
                  namespace: dicomsr.viewport,
                  displaySetsToDisplay: [dicomsr.sopClassHandler, dicomsr.sopClassHandler3D],
                },
                {
                  namespace: dicompdf.viewport,
                  displaySetsToDisplay: [dicompdf.sopClassHandler],
                },
              ],
            },
          };
        },
      },
    ],
    extensions: extensionDependencies,
    // Default protocol gets self-registered by default in the init
    hangingProtocol: 'default',
    // Order is important in sop class handlers when two handlers both use
    // the same sop class under different situations.  In that case, the more
    // general handler needs to come last.  For this case, the dicomvideo must
    // come first to remove video transfer syntax before ohif uses images
    sopClassHandlers: [
      dicomvideo.sopClassHandler,
      dicomSeg.sopClassHandler,
      dicomPmap.sopClassHandler,
      ohif.sopClassHandler,
      ohif.wsiSopClassHandler,
      dicompdf.sopClassHandler,
      dicomsr.sopClassHandler3D,
      dicomsr.sopClassHandler,
      dicomRT.sopClassHandler,
    ],
    ...modeConfiguration,
  };
}

const mode = {
  id,
  modeFactory,
  extensionDependencies,
};

export default mode;
export { initToolGroups, toolbarButtons };
