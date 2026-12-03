import React from 'react';
import * as cornerstone from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  Enums as cs3DEnums,
  imageLoadPoolManager,
  imageRetrievalPoolManager,
} from '@cornerstonejs/core';
import { Enums as cs3DToolsEnums } from '@cornerstonejs/tools';
import { utilities as csMetadataUtilities } from '@cornerstonejs/metadata';
import { Types } from '@ohif/core';
import Enums from './enums';

import init from './init';
import getCustomizationModule from './getCustomizationModule';
import getCommandsModule from './commandsModule';
import getHangingProtocolModule from './getHangingProtocolModule';
import getToolbarModule from './getToolbarModule';
import ToolGroupService from './services/ToolGroupService';
import SyncGroupService from './services/SyncGroupService';
import SegmentationService from './services/SegmentationService';
import CornerstoneCacheService from './services/CornerstoneCacheService';
import CornerstoneViewportService from './services/ViewportService/CornerstoneViewportService';
import ColorbarService from './services/ColorbarService';
import ViewedDataService from './services/ViewedDataService';
import * as CornerstoneExtensionTypes from './types';

import { toolNames } from './initCornerstoneTools';
import { getEnabledElement, reset as enabledElementReset, setEnabledElement } from './state';
import dicomLoaderService from './utils/dicomLoaderService';
import getActiveViewportEnabledElement from './utils/getActiveViewportEnabledElement';

import { id } from './id';
import { measurementMappingUtils } from './utils/measurementServiceMappings';
import PlanarFreehandROI from './utils/measurementServiceMappings/PlanarFreehandROI';
import RectangleROI from './utils/measurementServiceMappings/RectangleROI';
import type { PublicViewportOptions } from './services/ViewportService/Viewport';
import ImageOverlayViewerTool from './tools/ImageOverlayViewerTool';
import getSOPInstanceAttributes from './utils/measurementServiceMappings/utils/getSOPInstanceAttributes';
import {
  getViewportAdapter,
  getViewportFocalPoint,
  isNextViewport,
  isVolumeRenderingViewport,
} from './services/ViewportService/adapter';
import { isNextViewportsEnabled } from './utils/nextViewports';
import {
  NEXT_FUSION_PT_OPACITY,
  NEXT_OVERLAY_OPACITY,
  getHydrationViewportTypeForModality,
} from './utils/nextViewportPolicies';
import { findNearbyToolData } from './utils/findNearbyToolData';
import { createFrameViewSynchronizer } from './synchronizers/frameViewSynchronizer';
import { getSopClassHandlerModule } from './getSopClassHandlerModule';
import { getDynamicVolumeInfo } from '@cornerstonejs/core/utilities';
import {
  useLutPresentationStore,
  usePositionPresentationStore,
  useSegmentationPresentationStore,
  useSynchronizersStore,
  useSelectedSegmentationsForViewportStore,
} from './stores';
import { useToggleOneUpViewportGridStore } from '@ohif/extension-default';
import { useActiveViewportSegmentationRepresentations } from './hooks/useActiveViewportSegmentationRepresentations';
import { useMeasurements } from './hooks/useMeasurements';
import getPanelModule from './getPanelModule';
import PanelSegmentation from './panels/PanelSegmentation';
import PanelMeasurement from './panels/PanelMeasurement';
import { useSegmentations } from './hooks/useSegmentations';
import { StudySummaryFromMetadata } from './components/StudySummaryFromMetadata';
import CornerstoneViewportDownloadForm from './utils/CornerstoneViewportDownloadForm';
import utils from './utils';
import { useMeasurementTracking } from './hooks/useMeasurementTracking';
import { setUpSegmentationEventHandlers } from './utils/setUpSegmentationEventHandlers';
import { setUpAnnotationEventHandlers } from './utils/setUpAnnotationEventHandlers';
import update from 'immutability-helper';
export * from './components';

const { imageRetrieveMetadataProvider } = cornerstone.utilities;

const Component = React.lazy(() => {
  return import(/* webpackPrefetch: true */ './Viewport/OHIFCornerstoneViewport');
});

const OHIFCornerstoneViewport = props => {
  return (
    <React.Suspense fallback={<div>Loading...</div>}>
      <Component {...props} />
    </React.Suspense>
  );
};

const DEFAULT_STACK_RETRIEVE_OPTIONS = {
  retrieveOptions: {
    single: {
      streaming: true,
      decodeLevel: 1,
    },
  },
};

/** Normalize to immutability-helper spec: plain object → $merge, otherwise use as-is. */
const toUpdateSpec = (obj: object) =>
  obj != null && typeof obj === 'object' && Object.keys(obj).some(k => k.startsWith('$'))
    ? obj
    : { $merge: (obj ?? {}) as object };

const unsubscriptions = [];
/**
 *
 */
const cornerstoneExtension: Types.Extensions.Extension = {
  /**
   * Only required property. Should be a unique value across all extensions.
   */
  id,

  onModeEnter: ({ servicesManager, commandsManager, extensionManager }: withAppTypes): void => {
    const {
      cornerstoneViewportService,
      toolbarService,
      segmentationService,
      customizationService,
    } = servicesManager.services;

    const { unsubscriptions: segmentationUnsubscriptions } = setUpSegmentationEventHandlers({
      servicesManager,
      commandsManager,
    });
    unsubscriptions.push(...segmentationUnsubscriptions);

    const annotationUnsubscriptions = setUpAnnotationEventHandlers();
    unsubscriptions.push(...annotationUnsubscriptions);

    toolbarService.registerEventForToolbarUpdate(cornerstoneViewportService, [
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
    ]);

    toolbarService.registerEventForToolbarUpdate(segmentationService, [
      segmentationService.EVENTS.SEGMENTATION_REMOVED,
      segmentationService.EVENTS.SEGMENTATION_MODIFIED,
      segmentationService.EVENTS.SEGMENTATION_ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
    ]);

    toolbarService.registerEventForToolbarUpdate(cornerstone.eventTarget, [
      cornerstoneTools.Enums.Events.TOOL_ACTIVATED,
    ]);

    // Apply the undo/redo history size on mode entry rather than in
    // preRegistration, because the global customizations are applied after
    // the extensions register.
    cornerstone.utilities.HistoryMemo.DefaultHistoryMemo.size =
      customizationService.getCustomization('cornerstone.maxUndoRedoCacheSize') || 50;

    const sourceConfig = extensionManager?.getActiveDataSource?.()?.[0]?.getConfig?.() ?? {};

    // Configure the interleaved/HTJ2K loader
    imageRetrieveMetadataProvider.clear();
    // Volumes load every 64th image first and copy it to the empty frames around it, then refine.
    // The data source `volumeRetrieveOptions` can name another ProgressiveRetrieveImages stage set
    // (for example 'interleavedRetrieveStages', the 3.13 default) or give a `{ stages }` object.
    const volumeOptions = sourceConfig.volumeRetrieveOptions ?? 'coarseInterleavedRetrieveStages';
    const volumeStages =
      typeof volumeOptions === 'string'
        ? cornerstone.ProgressiveRetrieveImages[volumeOptions]
        : volumeOptions;
    if (!volumeStages?.stages) {
      console.warn('volumeRetrieveOptions is not a retrieve stage set:', volumeOptions);
    }
    imageRetrieveMetadataProvider.add(
      'volume',
      volumeStages?.stages
        ? volumeStages
        : cornerstone.ProgressiveRetrieveImages.coarseInterleavedRetrieveStages
    );

    /**
     * Stack retrieve options: read from active data source configuration.
     * Pass an immutability-helper spec (e.g. { $merge: {...} } or { $set: {...} }) in
     * stackRetrieveOptions to customize. Plain object is treated as $merge for backward compat.
     * Set streaming: false for uncompressed DICOM that requires full file before decode.
     */
    const config = sourceConfig.stackRetrieveOptions ?? {};
    const stackOptions = update(
      DEFAULT_STACK_RETRIEVE_OPTIONS,
      toUpdateSpec(config)
    ) as typeof DEFAULT_STACK_RETRIEVE_OPTIONS;
    imageRetrieveMetadataProvider.add('stack', stackOptions);
  },
  getPanelModule,
  onModeExit: ({ servicesManager }: withAppTypes): void => {
    unsubscriptions.forEach(unsubscribe => unsubscribe());
    // Clear the unsubscriptions
    unsubscriptions.length = 0;

    const { cineService, segmentationService } = servicesManager.services;
    // Empty out the image load and retrieval pools to prevent memory leaks
    // on the mode exits
    Object.values(cs3DEnums.RequestType).forEach(type => {
      imageLoadPoolManager.clearRequestStack(type);
      imageRetrievalPoolManager.clearRequestStack(type);
    });

    // Release the typed metadata registry (NATURALIZED instances registered via
    // prefetchPart10Instance hold full compressed Part 10 buffers that live
    // outside the size-capped cornerstone image cache)
    csMetadataUtilities.clearCacheData();

    cineService.setIsCineEnabled(false);

    enabledElementReset();

    useLutPresentationStore.getState().clearLutPresentationStore();
    usePositionPresentationStore.getState().clearPositionPresentationStore();
    useSynchronizersStore.getState().clearSynchronizersStore();
    useToggleOneUpViewportGridStore.getState().clearToggleOneUpViewportGridStore();
    useSegmentationPresentationStore.getState().clearSegmentationPresentationStore();
    useSelectedSegmentationsForViewportStore
      .getState()
      .clearSelectedSegmentationsForViewportStore();
    servicesManager.services.viewedDataService?.clearViewedData();
    segmentationService.removeAllSegmentations();
  },

  /**
   * Register the Cornerstone 3D services and set them up for use.
   *
   * @param configuration.csToolsConfig - Passed directly to `initCornerstoneTools`
   */
  preRegistration: async function (props: Types.Extensions.ExtensionParams): Promise<void> {
    const { servicesManager } = props;
    servicesManager.registerService(CornerstoneViewportService.REGISTRATION);
    servicesManager.registerService(ToolGroupService.REGISTRATION);
    servicesManager.registerService(SyncGroupService.REGISTRATION);
    servicesManager.registerService(SegmentationService.REGISTRATION);
    servicesManager.registerService(CornerstoneCacheService.REGISTRATION);
    servicesManager.registerService(ColorbarService.REGISTRATION);
    servicesManager.registerService(ViewedDataService.REGISTRATION);

    const { syncGroupService } = servicesManager.services;
    syncGroupService.registerCustomSynchronizer('frameview', createFrameViewSynchronizer);

    await init.call(this, props);
  },
  getToolbarModule,
  getHangingProtocolModule,
  getViewportModule({ servicesManager, commandsManager }) {
    const ExtendedOHIFCornerstoneViewport = props => {
      const { toolbarService } = servicesManager.services;

      return (
        <OHIFCornerstoneViewport
          {...props}
          toolbarService={toolbarService}
          servicesManager={servicesManager}
          commandsManager={commandsManager}
        />
      );
    };

    return [
      {
        name: 'cornerstone',
        component: ExtendedOHIFCornerstoneViewport,
        isReferenceViewable: utils.isReferenceViewable.bind(null, servicesManager),
      },
    ];
  },
  getCommandsModule,
  getCustomizationModule,
  getUtilityModule({ servicesManager }) {
    return [
      {
        name: 'common',
        exports: {
          getCornerstoneLibraries: () => {
            return { cornerstone, cornerstoneTools };
          },
          getEnabledElement,
          dicomLoaderService,
        },
      },
      {
        name: 'core',
        exports: {
          Enums: cs3DEnums,
        },
      },
      {
        name: 'tools',
        exports: {
          toolNames,
          Enums: cs3DToolsEnums,
          // Lets a mode leave out tools that do not support generic ("next") viewports.
          isNextViewportsEnabled,
        },
      },
      {
        name: 'volumeLoader',
        exports: {
          getDynamicVolumeInfo,
        },
      },
    ];
  },
  getSopClassHandlerModule,
};

export type { PublicViewportOptions };
export {
  measurementMappingUtils,
  PlanarFreehandROI,
  RectangleROI,
  CornerstoneExtensionTypes as Types,
  toolNames,
  getActiveViewportEnabledElement,
  setEnabledElement,
  findNearbyToolData,
  getEnabledElement,
  ImageOverlayViewerTool,
  getSOPInstanceAttributes,
  getViewportAdapter,
  getViewportFocalPoint,
  isNextViewport,
  isVolumeRenderingViewport,
  isNextViewportsEnabled,
  NEXT_FUSION_PT_OPACITY,
  NEXT_OVERLAY_OPACITY,
  getHydrationViewportTypeForModality,
  dicomLoaderService,
  // Export all stores
  useLutPresentationStore,
  usePositionPresentationStore,
  useSegmentationPresentationStore,
  useSynchronizersStore,
  useSelectedSegmentationsForViewportStore,
  Enums,
  useMeasurements,
  useActiveViewportSegmentationRepresentations,
  useSegmentations,
  PanelSegmentation,
  PanelMeasurement,
  StudySummaryFromMetadata,
  CornerstoneViewportDownloadForm,
  utils,
  OHIFCornerstoneViewport,
  useMeasurementTracking,
};

// Export constants
export { VOLUME_LOADER_SCHEME, DYNAMIC_VOLUME_LOADER_SCHEME } from './constants';
export {
  GPU_SETTINGS_PRESET_CUSTOMIZATION_ID,
  GPU_SETTINGS_PRESET_STORAGE_KEY,
  USER_SELECTABLE_GPU_SETTINGS_PRESETS,
  isUserSelectableGpuSettingsPreset,
  readUserGpuSettingsPreset,
  writeUserGpuSettingsPreset,
} from './utils/gpuSettingsPresetPreference';
export type { UserSelectableGpuSettingsPreset } from './utils/gpuSettingsPresetPreference';
export {
  DEFAULT_INTERACTIVE_FIDELITY,
  INTERACTIVE_FIDELITY_STORAGE_KEY,
  INTERACTIVE_FIDELITY_TARGET_FPS_MAX,
  INTERACTIVE_FIDELITY_TARGET_FPS_MIN,
  clampTargetFps,
  normalizeInteractiveFidelityPreference,
  readInteractiveFidelityPreference,
  writeInteractiveFidelityPreference,
} from './utils/interactiveFidelityPreference';
export type { InteractiveFidelityPreference } from './utils/interactiveFidelityPreference';
export {
  GPU_MEMORY_BUCKETS_GB,
  GPU_MEMORY_FAILURE_FIXTURE_IDS,
  GPU_MEMORY_LIMIT_STEPS_BYTES,
  GPU_MEMORY_MIN_BYTES,
  GIGABYTE,
  MEGABYTE,
  acknowledgeGpuMemoryFailure,
  applySuggestedGpuMemoryLimit,
  canRunGpuMemoryCalibration,
  clearMockGpuMemoryState,
  formatGpuBytes,
  getGpuMemoryHistory,
  getGpuMemoryStatus,
  getLastGpuMemoryFailure,
  nextLowerGpuBucketBytes,
  parseGpuMemoryFreeValue,
  requestCpuRendering,
  restorePendingGpuMemoryFailure,
  runGpuMemoryCalibration,
  simulateGpuMemoryFailure,
  simulateOtherTabWebGLBlock,
  simulatePendingCrashFailure,
  subscribeGpuMemoryCalibrated,
  subscribeGpuMemoryFailure,
  subscribeWebGLAvailability,
} from './utils/gpuMemoryFacade';
export {
  default as GpuMemoryLimitControls,
  nearestGpuMemoryLimitStep,
} from './components/GpuMemoryLimitControls';
export type {
  GpuMemoryCalibrationResult,
  GpuMemoryFailureDetail,
  GpuMemoryFailureFixtureId,
  GpuMemoryHistory,
  GpuMemoryStatus,
  WebGLAvailabilityDetail,
} from './utils/gpuMemoryTypes';
export default cornerstoneExtension;
export { extensionCornerstoneLog } from './log';
