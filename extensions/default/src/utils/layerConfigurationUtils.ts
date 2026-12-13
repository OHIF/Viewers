import { OVERLAY_OPACITY } from '@ohif/extension-cornerstone';

export const DERIVED_OVERLAY_MODALITIES = ['SEG', 'RTSTRUCT'];
export const DEFAULT_COLORMAP = 'hsv';
export const DEFAULT_OPACITY = 0.9;
export const DEFAULT_OPACITY_PERCENT = DEFAULT_OPACITY * 100;

/**
 * Get modality-specific color and opacity settings from the customization service
 */
export function getModalityOverlayColormap(customizationService, modality) {
  const modalityOverlayDefaultColorMaps = customizationService?.getCustomization(
    'cornerstone.modalityOverlayDefaultColorMaps'
  ) || { defaultSettings: {} };

  return (
    modalityOverlayDefaultColorMaps.defaultSettings[modality] || {
      colormap: DEFAULT_COLORMAP,
      opacity: DEFAULT_OPACITY,
    }
  );
}

/**
 * Create display set options based on modality and opacity settings: the
 * colormap of the modality and the opacity, given in percent, beside it.
 */
export function createColormapOverlayDisplaySetOptions(displaySet, opacity, customizationService) {
  if (displaySet.Modality === 'SEG') {
    return {};
  }

  const modalitySettings = getModalityOverlayColormap(customizationService, displaySet.Modality);
  return {
    colormap: {
      name: modalitySettings.colormap || DEFAULT_COLORMAP,
    },
    opacity: opacity / 100,
  };
}

/**
 * Whether OHIF shows the data of a viewport as volumes (the data shape of its
 * viewport info): such a viewport keeps the viewport type 'volume' when a
 * layer is added or removed. It says what OHIF loads and mounts, not how
 * Cornerstone3D draws the pane, which OHIF does not ask.
 */
function showsVolumeData(cornerstoneViewportService, viewportId: string): boolean {
  return cornerstoneViewportService.getViewportInfo(viewportId)?.getDataShape() === 'volume';
}

/**
 * Whether a display set is an RTSTRUCT of another display set than those the
 * viewport shows. Cornerstone3D places a labelmap and an image layer of
 * another series by their position on any planar pane; contours of another
 * display set are not part of that yet, so OHIF keeps the viewport type
 * 'volume' for them (CORNERSTONE3D_6_MIGRATION_LOG.md, M103).
 */
function isContourOfAnotherDisplaySet(
  displaySet,
  currentDisplaySetUIDs: string[],
  displaySetService
) {
  if (!displaySet.isOverlayDisplaySet || displaySet.Modality !== 'RTSTRUCT') {
    return false;
  }

  return !currentDisplaySetUIDs.every(uid => {
    const currentDisplaySet = displaySetService.getDisplaySetByUID(uid);
    return currentDisplaySet.isOverlayDisplaySet
      ? currentDisplaySet.referencedDisplaySetInstanceUID ===
          displaySet.referencedDisplaySetInstanceUID
      : uid === displaySet.referencedDisplaySetInstanceUID;
  });
}

/**
 * Configure viewport for adding a display set layer
 */
export function configureViewportForLayerAddition(params: {
  viewport: any;
  displaySetInstanceUID: string;
  currentDisplaySetUIDs: string[];
  servicesManager: AppTypes.ServicesManager;
}): any {
  const { viewport, displaySetInstanceUID, currentDisplaySetUIDs, servicesManager } = params;
  const { cornerstoneViewportService, displaySetService, customizationService } =
    servicesManager.services;

  const { viewportId } = viewport;

  // Set the display set UIDs for the viewport
  const allDisplaySetInstanceUIDs = [...currentDisplaySetUIDs, displaySetInstanceUID];
  viewport.displaySetInstanceUIDs = allDisplaySetInstanceUIDs;

  if (!viewport.viewportOptions) {
    viewport.viewportOptions = {};
  }

  const requestedLayerDisplaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);

  if (!viewport.viewportOptions.orientation) {
    viewport.viewportOptions.orientation = cornerstoneViewportService.getOrientation(viewportId);
  }

  // If a viewport type was already set do not reset it.
  if (!viewport.viewportOptions.viewportType) {
    viewport.viewportOptions.viewportType =
      showsVolumeData(cornerstoneViewportService, viewportId) ||
      isContourOfAnotherDisplaySet(
        requestedLayerDisplaySet,
        currentDisplaySetUIDs,
        displaySetService
      )
        ? 'volume'
        : 'stack';
  }

  // A live viewport starts an overlay at the OVERLAY_OPACITY policy of
  // @ohif/extension-cornerstone.
  const hasLiveViewport = !!cornerstoneViewportService.getCornerstoneViewport(viewportId);

  // create same amount of display set options as the number of display set UIDs
  const displaySetOptions = allDisplaySetInstanceUIDs.map((uid, index) => {
    // There is already a display set option for this display set, so return it.
    if (viewport.displaySetOptions?.[index]) {
      return viewport.displaySetOptions[index];
    }

    if (index === 0) {
      // no colormap for background
      return {};
    }

    const displaySet = displaySetService.getDisplaySetByUID(uid);
    const overlayOptions = createColormapOverlayDisplaySetOptions(
      displaySet,
      90,
      customizationService
    );

    if (hasLiveViewport && typeof overlayOptions.opacity === 'number') {
      overlayOptions.opacity = OVERLAY_OPACITY;
    }

    return overlayOptions;
  });

  viewport.displaySetOptions = displaySetOptions;

  return viewport;
}

/**
 * Configure viewport for removing a display set layer
 */
export function configureViewportForLayerRemoval(params: {
  viewport: any;
  displaySetInstanceUID: string;
  currentDisplaySetUIDs: string[];
  servicesManager: AppTypes.ServicesManager;
}): any {
  const { viewport, displaySetInstanceUID, currentDisplaySetUIDs, servicesManager } = params;
  const { cornerstoneViewportService, displaySetService } = servicesManager.services;

  const { viewportId } = viewport;

  // Filter out the display set to remove.
  const remainingDisplaySetUIDs = currentDisplaySetUIDs.filter(
    uid => uid !== displaySetInstanceUID
  );
  const removedDisplaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);
  const referencedDisplaySetInstanceUID = removedDisplaySet?.referencedDisplaySetInstanceUID;

  // An unhydrated overlay can be the viewport's only configured display set even
  // though it renders its referenced images underneath. Preserve those images
  // when the overlay itself is removed.
  viewport.displaySetInstanceUIDs =
    remainingDisplaySetUIDs.length === 0 &&
    removedDisplaySet?.isOverlayDisplaySet &&
    referencedDisplaySetInstanceUID &&
    referencedDisplaySetInstanceUID !== displaySetInstanceUID &&
    displaySetService.getDisplaySetByUID(referencedDisplaySetInstanceUID)
      ? [referencedDisplaySetInstanceUID]
      : remainingDisplaySetUIDs;

  if (!viewport.viewportOptions) {
    viewport.viewportOptions = {};
  }

  viewport.viewportOptions.viewportType = showsVolumeData(cornerstoneViewportService, viewportId)
    ? 'volume'
    : 'stack';

  // orientation
  if (!viewport.viewportOptions.orientation) {
    viewport.viewportOptions.orientation = cornerstoneViewportService.getOrientation(viewportId);
  }

  viewport.displaySetOptions = viewport.displaySetInstanceUIDs.map(
    id => viewport.displaySetOptions?.[currentDisplaySetUIDs.indexOf(id)] ?? {}
  );

  return viewport;
}

/**
 * Check if a display set can be added as a layer to the specified viewport
 */
export function canAddDisplaySetToViewport(params: {
  viewportId: string;
  displaySetInstanceUID: string;
  servicesManager: AppTypes.ServicesManager;
}): boolean {
  const { viewportId, displaySetInstanceUID, servicesManager } = params;
  const { displaySetService, viewportGridService } = servicesManager.services;

  // Check if the display set exists
  const displaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);
  if (!displaySet) {
    return false;
  }

  // Get current display sets in the viewport
  const currentDisplaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);

  // Check if the display set is already in the viewport
  if (currentDisplaySetUIDs.includes(displaySetInstanceUID)) {
    return false;
  }

  return true;
}
