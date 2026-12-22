import i18n from 'i18next';
import { ToolbarService } from '@ohif/core';
import {
  isValidMode,
  cornerstone,
  ohif,
  dicomsr,
  dicomvideo,
  dicompdf,
  dicomSeg,
  dicomPmap,
  layoutTemplate,
  modeFactory,
  modeInstance as basicModeInstance,
} from '@ohif/mode-basic';

import toolbarButtons from './toolbarButtons';
import { id } from './id';
import initToolGroups from './initToolGroups';

const { TOOLBAR_SECTIONS } = ToolbarService;

// Allow this mode by excluding non-imaging modalities such as SR, SEG
// Also, SM is not a simple imaging modalities, so exclude it.
const NON_IMAGE_MODALITIES = ['ECG', 'SR', 'SEG', 'RTSTRUCT'];

const testExtension = {
  measurements: '@ohif/extension-test.panelModule.panelMeasurementSeries',
};

const tracked = {
  measurements: '@ohif/extension-measurement-tracking.panelModule.trackedMeasurements',
  thumbnailList: '@ohif/extension-measurement-tracking.panelModule.seriesList',
};

const extensionDependencies = {
  '@ohif/extension-default': '^3.0.0',
  '@ohif/extension-cornerstone': '^3.0.0',
  '@ohif/extension-measurement-tracking': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-sr': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-seg': '^3.0.0',
  '@ohif/extension-cornerstone-dicom-pmap': '^3.0.0',
  '@ohif/extension-dicom-pdf': '^3.0.1',
  '@ohif/extension-dicom-video': '^3.0.1',
  '@ohif/extension-test': '^0.0.1',
};

/**
 * The test mode's toolbar layout, supplied as literal values rather than
 * `{ $reference }` capability-pack markers (the composition is resolved the
 * same way either — literals pass through untouched).
 */
const toolbarSections = {
  [TOOLBAR_SECTIONS.primary]: [
    'MeasurementTools',
    'Zoom',
    'WindowLevelGroup',
    'Pan',
    'Capture',
    'Layout',
    'MPR',
    'Crosshairs',
    'MoreTools',
  ],

  WindowLevelGroup: ['WindowLevel', 'Soft tissue', 'Lung', 'Liver', 'Bone', 'Brain'],

  [TOOLBAR_SECTIONS.viewportActionMenu.topLeft]: ['orientationMenu', 'dataOverlayMenu'],

  [TOOLBAR_SECTIONS.viewportActionMenu.bottomMiddle]: ['AdvancedRenderingControls'],

  AdvancedRenderingControls: ['voiManualControlMenu', 'Colorbar', 'opacityMenu', 'thresholdMenu'],

  [TOOLBAR_SECTIONS.viewportActionMenu.topRight]: [
    'findingsBadge',
    'trackingStatus',
    'navigationComponent',
  ],

  [TOOLBAR_SECTIONS.viewportActionMenu.bottomLeft]: ['windowLevelMenu'],

  MeasurementTools: [
    'Length',
    'Bidirectional',
    'ArrowAnnotate',
    'EllipticalROI',
    'CircleROI',
    'PlanarFreehandROI',
    'SplineROI',
    'LivewireContour',
  ],

  MoreTools: [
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
    'RectangleROI',
    'CalibrationLine',
    'TagBrowser',
    'AdvancedMagnify',
    'UltrasoundDirectionalTool',
    'WindowLevelRegion',
  ],
};

export const basicTestLayout = {
  id: ohif.layout,
  props: {
    // Literal panel lists; the shared layout template also accepts
    // customization names here.
    leftPanels: [tracked.thumbnailList],
    leftPanelResizable: true,
    rightPanels: [cornerstone.segmentation, tracked.measurements, testExtension.measurements],
    rightPanelResizable: true,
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

export const basicTestRoute = {
  path: 'basic-test',
  layoutTemplate,
  layoutInstance: basicTestLayout,
};

/**
 * Extends the basic mode instance: the shared onModeEnter/onModeExit are
 * inherited, and the test specifics (toolbar layout, tool groups, test
 * customizations) are supplied as instance data.
 */
export const modeInstance = {
  ...basicModeInstance,
  id,
  routeName: 'basic-test',
  displayName: i18n.t('Modes:Basic Test Mode'),
  // Literal toolbar values instead of the basic mode's customization names.
  toolbarButtons,
  toolbarSections,
  // Tool group setup used by the shared onModeEnter.
  initToolGroups,
  // The mode's own customizations, applied by the mode route as the bottom
  // layer of the mode scope: the test extension's custom context menu, plus
  // the undo hotkey used by the E2E tests.  Given as a literal here; modes may
  // also reference a registered block by name (see `basicModeCustomizations`).
  modeCustomizations: [
    '@ohif/extension-test.customizationModule.custom-context-menu',
    {
      'ohif.hotkeyBindings': {
        $push: [
          {
            commandName: 'undo',
            label: 'Undo',
            keys: ['ctrl+z'],
            isEditable: true,
          },
        ],
      },
    },
  ],

  isValidMode,
  nonModeModalities: NON_IMAGE_MODALITIES,
  routes: [basicTestRoute],
  extensions: extensionDependencies,
  hangingProtocol: 'default',
  sopClassHandlers: [
    dicomvideo.sopClassHandler,
    dicomSeg.sopClassHandler,
    dicomPmap.sopClassHandler,
    ohif.wsiSopClassHandler,
    ohif.sopClassHandler,
    dicompdf.sopClassHandler,
    dicomsr.sopClassHandler,
    dicomsr.sopClassHandler3D,
  ],
  hotkeys: {
    name: 'basic-test-hotkeys',
  },
};

const mode = {
  id,
  modeFactory,
  modeInstance,
  extensionDependencies,
};

export default mode;
export { initToolGroups };
