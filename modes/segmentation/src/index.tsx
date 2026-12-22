import { id } from './id';
import initToolGroups from './initToolGroups';
import setUpAutoTabSwitchHandler from './utils/setUpAutoTabSwitchHandler';
import {
  ohif,
  cornerstone,
  extensionDependencies,
  dicomRT,
  dicomsr,
  dicomSeg,
  isValidMode,
  onModeEnter as basicOnModeEnter,
  onModeExit,
  layoutTemplate,
  modeFactory,
} from '@ohif/mode-basic';

/**
 * Extends the basic mode enter with the segmentation panel auto tab switch
 * handling (switching between labelmap/contour panels as segmentations of the
 * relevant type become active).
 */
export function onModeEnter(ctx: withAppTypes) {
  basicOnModeEnter.call(this, ctx);

  const { segmentationService, viewportGridService, panelService } = ctx.servicesManager.services;

  const { unsubscribeAutoTabSwitchEvents } = setUpAutoTabSwitchHandler({
    segmentationService,
    viewportGridService,
    panelService,
  });

  this._unsubscriptions.push(...unsubscribeAutoTabSwitchEvents);
}

export const segmentationLayout = {
  id: ohif.layout,
  props: {
    // Literal panel lists; the mode route seeds them into the standard
    // `leftPanels` / `rightPanels` customizations so `mode` phase
    // blocks and global customizations can modify them.
    leftPanels: [ohif.thumbnailList],
    leftPanelResizable: true,
    // The mode starts on the first panel. The measurement panel lists, saves
    // and deletes the findings of a report.
    rightPanels: [
      cornerstone.labelMapSegmentationPanel,
      cornerstone.contourSegmentationPanel,
      cornerstone.measurements,
    ],
    rightPanelResizable: true,
    viewports: [
      {
        namespace: cornerstone.viewport,
        displaySetsToDisplay: [ohif.sopClassHandler],
      },
      {
        namespace: dicomsr.viewport,
        displaySetsToDisplay: [dicomsr.sopClassHandler, dicomsr.sopClassHandler3D],
      },
    ],
  },
};

export const segmentationRoute = {
  path: 'template',
  layoutTemplate,
  layoutInstance: segmentationLayout,
};

export const modeInstance = {
  id,
  routeName: 'segmentation',
  displayName: 'Segmentation',
  // Toolbar/tool-group composition: which capability packs this mode uses.
  // The mode route seeds these onto the Mode customization scope on enter, so
  // `?customization=` modules extend them through the `mode` phase (e.g. add
  // the measurement tools to the toolbar). Pack names are resolved when the
  // toolbar is registered.
  toolbarButtons: [
    { $reference: 'cornerstone.toolbarButtons' },
    { $reference: 'cornerstone.segmentationToolbarButtons' },
  ],
  toolbarSections: [
    { $reference: 'cornerstone.segmentationModeToolbarSections' },
    { $reference: 'cornerstone.segmentationToolbarSections' },
  ],
  toolGroupAdditions: {
    // Passive tools draw SR measurements and let readers edit them after Load.
    // The segmentationAnnotationTools customization adds toolbar buttons for new drawings.
    default: [{ $reference: 'cornerstone.annotationTools' }],
    mpr: [{ $reference: 'cornerstone.annotationTools' }],
    volume3d: [{ $reference: 'cornerstone.orientationControllerTools' }],
  },
  // Tool group setup used by onModeEnter; extending modes can replace it.
  initToolGroups,
  // The mode's own customizations, applied by the mode route as the bottom
  // layer of the mode scope.  Unlike basic, the registered block is empty (no
  // `panelSegmentation.disableEditing`): the segmentation panel is editable.
  modeCustomizations: 'segmentationModeCustomizations',
  activatePanelTriggers: [],

  /**
   * Lifecycle hooks
   */
  onModeEnter,
  onModeExit,
  validationTags: {
    study: [],
    series: [],
  },

  // Data-driven validity: valid unless the study ONLY contains modalities that
  // segmentation cannot be performed on.
  isValidMode,
  nonModeModalities: ['SM', 'ECG', 'OT', 'DOC'],
  routes: [segmentationRoute],
  extensions: extensionDependencies,
  // Prefer the grid layout hanging protocol when applicable.
  hangingProtocol: ['@ohif/mnGrid'],
  sopClassHandlers: [
    ohif.sopClassHandler,
    dicomSeg.sopClassHandler,
    dicomRT.sopClassHandler,
    dicomsr.sopClassHandler3D,
    dicomsr.sopClassHandler,
  ],
};

/**
 * Customizations the mode registers (Default scope) when it loads.  The mode's
 * own block is empty — the segmentation panel is editable in this mode — but
 * it is registered so bootstrap / `?customization=` modules can add
 * mode-scoped values to it.
 */
export const customizations = {
  segmentationModeCustomizations: {},
};

/**
 * The mode uses the basic mode's `modeFactory`, which applies
 * immutability-helper commands from `modeConfiguration` onto `modeInstance`,
 * so a site can define a `mySegmentation` mode that extends this one.
 */
const mode = {
  id,
  modeFactory,
  modeInstance,
  extensionDependencies,
  customizations,
};

export default mode;
export { initToolGroups };
