import OHIF, { errorHandler } from '@ohif/core';
import React from 'react';

import * as cornerstone from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  init as cs3DInit,
  eventTarget,
  EVENTS,
  metaData,
  imageLoadPoolManager,
  Settings,
  utilities as csUtilities,
} from '@cornerstonejs/core';

import initWADOImageLoader from './initWADOImageLoader';
import initCornerstoneTools from './initCornerstoneTools';

import { connectToolsToMeasurementService } from './initMeasurementService';
import initCineService from './initCineService';
import initStudyPrefetcherService from './initStudyPrefetcherService';
import initContextMenu from './initContextMenu';
import initDoubleClick from './initDoubleClick';
import initViewTiming from './utils/initViewTiming';
import initGpuSettingsPreset from './utils/initGpuSettingsPreset';
import { canEditFindings } from './utils/loadFindings';
import { colormaps } from './utils/colormaps';
import { useLutPresentationStore } from './stores/useLutPresentationStore';
import { usePositionPresentationStore } from './stores/usePositionPresentationStore';
import { initializeWebWorkerProgressHandler } from './utils/initWebWorkerProgressHandler';

const { registerColormap } = csUtilities.colormap;

// The integration tests and the viewer's developer console use these handles.
declare global {
  interface Window {
    cornerstone: typeof cornerstone;
    cornerstoneTools: typeof cornerstoneTools;
    services: AppTypes.Services;
    extensionManager: AppTypes.ExtensionManager;
    commandsManager: AppTypes.CommandsManager;
    PUBLIC_LIB_URL?: string;
  }
}

export default async function init({
  servicesManager,
  commandsManager,
  extensionManager,
  appConfig,
}: withAppTypes<{ appConfig: AppTypes.Config }>): Promise<void> {
  // Use a public library path of PUBLIC_URL plus the component name
  // This safely separates components that are loaded as-is.
  window.PUBLIC_LIB_URL ||= './${component}/';

  // Enable cornerstone's stats/debug overlay when `?debug=true` is in the URL.
  // Mirrors the cornerstone demo trigger so the same overlay is available inside
  // OHIF: FPS / MS / MB panels plus the per-viewport actor & mapper bindings.
  const params = new URLSearchParams(window.location.search);
  const statsOverlay = params.get('debug') === 'true';
  const backend = params.get('renderBackend') || appConfig.renderBackend || 'auto';

  // OHIF owns the fidelity indicator (top-right action corner); turn off CS3D's .fi-root
  // so it cannot cover menus (z-index 1000).
  await cs3DInit({
    peerImport: appConfig.peerImport,
    debug: { statsOverlay },
    dangerouslyDisableFidelityIndicator: true,
    rendering: {
      ...(appConfig.strictSliceSpacing != null && {
        strictSliceSpacing: appConfig.strictSliceSpacing,
      }),
      ...(appConfig.lossyDownsampling && { lossyDownsampling: appConfig.lossyDownsampling }),
      planar: { renderBackend: backend as cornerstone.RenderBackendValue },
    },
  });

  // For debugging large datasets, otherwise prefer the defaults
  const { maxCacheSize } = appConfig;
  if (maxCacheSize) {
    cornerstone.cache.setMaxCacheSize(maxCacheSize);
  }

  initCornerstoneTools(appConfig.segmentation);

  Settings.getRuntimeSettings().set('useCursors', Boolean(appConfig.useCursors));

  const {
    userAuthenticationService,
    customizationService,
    uiModalService,
    uiNotificationService,
    cornerstoneViewportService,
    hangingProtocolService,
    viewportGridService,
    measurementService,
    colorbarService,
    toolbarService,
    displaySetService,
  } = servicesManager.services;

  initGpuSettingsPreset({ customizationService, appConfig });

  toolbarService.registerEventForToolbarUpdate(colorbarService, [
    colorbarService.EVENTS.STATE_CHANGED,
  ]);

  // Register once for the application. Registering on each mode entry keeps
  // old toolbar callbacks alive when users return to the worklist.
  toolbarService.registerEventForToolbarUpdate(cornerstoneViewportService, [
    cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
  ]);
  const toolEvents = cornerstoneTools.Enums.Events;
  toolbarService.registerEventForToolbarUpdate(eventTarget, [
    toolEvents.TOOL_ACTIVATED,
    toolEvents.DISPLAY_MODIFIED,
    toolEvents.SEGMENTATION_ADDED,
    toolEvents.SEGMENTATION_REMOVED,
    toolEvents.SEGMENTATION_MODIFIED,
  ]);
  eventTarget.addEventListener(toolEvents.CHANGE_REFUSED, ({ detail }) => {
    if (detail.reason === 'readOnly' || detail.reason === 'locked') {
      const viewportId = detail.viewportId ?? viewportGridService.getActiveViewportId();
      const reviewId = viewportId && viewportGridService.getReview(viewportId);
      const canLoadForEditing =
        reviewId &&
        reviewId === detail.collectionId &&
        !viewportGridService.isLocked(viewportId) &&
        canEditFindings({ customizationService }, displaySetService.getDisplaySetByUID(reviewId));
      const readOnly = canLoadForEditing
        ? 'This item is read-only. Load it to make changes.'
        : 'This item is read-only.';
      uiNotificationService.show({
        title: 'Change unavailable',
        message: detail.reason === 'readOnly' ? readOnly : 'Unlock this item before changing it.',
        id: 'cornerstone-refused-' + detail.reason,
        type: 'warning',
        allowDuplicates: false,
      });
    }
  });

  window.cornerstone = cornerstone;
  window.cornerstoneTools = cornerstoneTools;
  window.services = servicesManager.services;
  window.extensionManager = extensionManager;
  window.commandsManager = commandsManager;

  if (
    appConfig.showCPUFallbackMessage &&
    cornerstone.getRenderBackend() === 'auto' &&
    cornerstone.getEffectiveRenderBackend() === 'cpu'
  ) {
    _showCPURenderingModal(uiModalService, hangingProtocolService);
  }
  const { getPresentationId: getLutPresentationId } = useLutPresentationStore.getState();

  const { getPresentationId: getPositionPresentationId } = usePositionPresentationStore.getState();

  // register presentation id providers
  viewportGridService.addPresentationIdProvider(
    'positionPresentationId',
    getPositionPresentationId
  );
  viewportGridService.addPresentationIdProvider('lutPresentationId', getLutPresentationId);
  viewportGridService.setViewReader((viewportId, displaySetId) =>
    cornerstoneViewportService.getPaneView(viewportId, displaySetId)
  );

  // Imported contours start as outlines. Editable collections may override this per pane.
  cornerstoneTools.segmentation.setDefaultStyle(
    cornerstoneTools.Enums.SegmentationRepresentations.Contour,
    {
      fillAlpha: 0.5,
      fillAlphaInactive: 0.4,
      renderFill: false,
      renderFillInactive: false,
    }
  );

  const metadataProvider = OHIF.classes.MetadataProvider;

  // These are set reasonably low to allow for interleaved retrieves and slower
  // connections.
  const { RequestType } = cornerstone.Enums;
  imageLoadPoolManager.maxNumRequests = {
    [RequestType.Interaction]: appConfig?.maxNumRequests?.interaction || 10,
    [RequestType.Thumbnail]: appConfig?.maxNumRequests?.thumbnail || 5,
    [RequestType.Prefetch]: appConfig?.maxNumRequests?.prefetch || 5,
    [RequestType.Compute]: appConfig?.maxNumRequests?.compute || 10,
  };

  initWADOImageLoader(userAuthenticationService, appConfig, extensionManager);

  // Add OHIF metadata providers after dicomImageLoader.init().
  // The linked metadata branch clears providers during loader init.
  metaData.addProvider(csUtilities.genericMetadataProvider.get, 9998);
  metaData.addProvider(
    csUtilities.calibratedPixelSpacingMetadataProvider.get.bind(
      csUtilities.calibratedPixelSpacingMetadataProvider
    )
  ); // this provider is required for Calibration tool
  metaData.addProvider(metadataProvider.get.bind(metadataProvider), 9999);

  /* Measurement Service */
  this.measurementServiceSource = connectToolsToMeasurementService({
    servicesManager,
    commandsManager,
    extensionManager,
  });

  initCineService(servicesManager);
  initStudyPrefetcherService(servicesManager);

  measurementService.subscribe(
    measurementService.EVENTS.JUMP_TO_MEASUREMENT,
    (evt: { measurement: unknown; viewportId: string }) => {
      const { measurement, viewportId } = evt;
      commandsManager.runCommand('jumpToMeasurementViewport', { measurement, viewportId });
    }
  );

  initContextMenu({
    cornerstoneViewportService,
    customizationService,
    commandsManager,
  });

  initDoubleClick({
    customizationService,
    commandsManager,
  });

  /**
   * Runs error handler for failed requests.
   * @param event
   */
  const imageLoadFailedHandler = ({ detail }) => {
    const handler = errorHandler.getHTTPErrorHandler();
    if (typeof handler === 'function') {
      handler(detail.error);
    }
  };

  eventTarget.addEventListener(EVENTS.IMAGE_LOAD_FAILED, imageLoadFailedHandler);
  eventTarget.addEventListener(EVENTS.IMAGE_LOAD_ERROR, imageLoadFailedHandler);

  // Cornerstone dispatches camera resets to the tools of the owning group.
  eventTarget.addEventListener(EVENTS.ELEMENT_ENABLED, ({ detail: { element } }) => {
    initViewTiming({ element });
  });

  colormaps.forEach(registerColormap);

  // Event listener
  eventTarget.addEventListenerDebounced(
    EVENTS.ERROR_EVENT,
    ({ detail }) => {
      // Create a stable ID for deduplication based on error type and message
      const errorId = `cornerstone-error-${detail.type}-${detail.message.substring(0, 50)}`;

      uiNotificationService.show({
        title: detail.type,
        message: detail.message,
        type: 'error',
        id: errorId,
        allowDuplicates: false, // Prevent duplicate error notifications
        deduplicationInterval: 30000, // 30 seconds deduplication window
      });
    },
    100
  );

  initializeWebWorkerProgressHandler(servicesManager.services.uiNotificationService);
}

function CPUModal() {
  return (
    <div>
      <p>
        Hardware acceleration is unavailable. OHIF is using CPU rendering. Some features may be
        unavailable or slower on this device.
      </p>
    </div>
  );
}

function _showCPURenderingModal(uiModalService, hangingProtocolService) {
  const { unsubscribe } = hangingProtocolService.subscribe(
    hangingProtocolService.EVENTS.PROTOCOL_CHANGED,
    () => {
      unsubscribe();
      uiModalService.show({ content: CPUModal, title: 'OHIF is using CPU rendering' });
    }
  );
}
