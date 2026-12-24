import getViewportModule, { OHIFCornerstoneViewport } from './getViewportModule';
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
import { setUpSegmentationEventHandlers } from './utils/segmentationHandlers';
import { registerEligibility } from './services/ViewportService/scope';
import getCustomizationModule from './getCustomizationModule';
import getCommandsModule from './commandsModule';
import getHangingProtocolModule from './getHangingProtocolModule';
import getToolbarModule from './getToolbarModule';
import ToolGroupService from './services/ToolGroupService';
import SyncGroupService from './services/SyncGroupService';
import SegmentationService from './services/SegmentationService';
import CornerstoneViewportService from './services/ViewportService/CornerstoneViewportService';
import ColorbarService from './services/ColorbarService';
import ViewedDataService from './services/ViewedDataService';
import * as CornerstoneExtensionTypes from './types';

import { toolNames } from './initCornerstoneTools';
import { referenceLineColor } from './utils/referenceLineColor';
import getActiveViewportEnabledElement from './utils/getActiveViewportEnabledElement';

import { id } from './id';
import { measurementMappingUtils } from './utils/measurementServiceMappings';
import PlanarFreehandROI from './utils/measurementServiceMappings/PlanarFreehandROI';
import RectangleROI from './utils/measurementServiceMappings/RectangleROI';
import ImageOverlayViewerTool from './tools/ImageOverlayViewerTool';
import getSOPInstanceAttributes from './utils/measurementServiceMappings/utils/getSOPInstanceAttributes';
import { findNearbyToolData } from './utils/findNearbyToolData';
import { createFrameViewSynchronizer } from './synchronizers/frameViewSynchronizer';
import { createFrameViewImage } from './hps/frameView';
import { getSopClassHandlerModule } from './getSopClassHandlerModule';
import { useLutPresentationStore, usePositionPresentationStore } from './stores';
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
import { setUpAnnotationEventHandlers } from './utils/setUpAnnotationEventHandlers';
import update from 'immutability-helper';
export * from './components';

const { imageRetrieveMetadataProvider } = cornerstone.utilities;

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

const unsubscriptions: Array<() => void> = [];
const cornerstoneExtension: Types.Extensions.Extension = {
  /**
   * Only required property. Should be a unique value across all extensions.
   */
  id,

  onModeEnter: ({ servicesManager, extensionManager, commandsManager }: withAppTypes): void => {
    const { customizationService } = servicesManager.services;

    unsubscriptions.push(registerEligibility(servicesManager.services.viewportGridService));
    const annotationUnsubscriptions = setUpAnnotationEventHandlers();
    unsubscriptions.push(...annotationUnsubscriptions);
    const statistics = setUpSegmentationEventHandlers({ servicesManager, commandsManager });
    unsubscriptions.push(...statistics.unsubscriptions);

    // Apply the undo/redo history size on mode entry rather than in
    // preRegistration, because the global customizations are applied after
    // the extensions register.
    cornerstone.utilities.HistoryMemo.DefaultHistoryMemo.size =
      customizationService.getCustomization('cornerstone.maxUndoRedoCacheSize') || 50;

    const sourceConfig = extensionManager?.getActiveDataSource?.()?.[0]?.getConfig?.() ?? {};

    // Configure the interleaved/HTJ2K loader
    imageRetrieveMetadataProvider.clear();
    // Volumes load the middle and last images, then every 64th image, and copy each image to the
    // empty frames around it, then refine.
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

    const { cineService } = servicesManager.services;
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

    useLutPresentationStore.getState().clearLutPresentationStore();
    usePositionPresentationStore.getState().clearPositionPresentationStore();
    servicesManager.services.viewedDataService?.clearViewedData();
    // A mode can own protected imports as well as editable records. A normal
    // delete deliberately refuses to remove protected records.
    const { annotation, segmentation, unload } = cornerstoneTools;
    const collections = new Set<string>(['default']);
    for (const record of [
      ...annotation.state.getAnnotations(),
      ...segmentation.state.getSegmentations(),
    ]) {
      if (record.collectionId) {
        collections.add(record.collectionId);
      }
    }
    collections.forEach(collectionId => unload({ collectionId }));
    cornerstone.utilities.HistoryMemo.DefaultHistoryMemo.clear();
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
    servicesManager.registerService(ColorbarService.REGISTRATION);
    servicesManager.registerService(ViewedDataService.REGISTRATION);

    const { hangingProtocolService, syncGroupService } = servicesManager.services;
    syncGroupService.registerCustomSynchronizer('frameview', id =>
      createFrameViewSynchronizer(id, servicesManager.services)
    );
    hangingProtocolService.addCustomAttribute(
      'frameViewImage',
      'The image that a viewport of Frame View opens on',
      createFrameViewImage(servicesManager)
    );

    await init.call(this, props);
  },
  getToolbarModule,
  getHangingProtocolModule,
  getViewportModule,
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
          getReferenceLineColor: (viewportId: string) =>
            referenceLineColor(servicesManager.services.viewportGridService, viewportId),
          Enums: cs3DToolsEnums,
        },
      },
    ];
  },
  getSopClassHandlerModule,
};

export {
  measurementMappingUtils,
  PlanarFreehandROI,
  RectangleROI,
  CornerstoneExtensionTypes as Types,
  toolNames,
  getActiveViewportEnabledElement,
  findNearbyToolData,
  ImageOverlayViewerTool,
  getSOPInstanceAttributes,
  // Export all stores
  useLutPresentationStore,
  usePositionPresentationStore,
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
  createMeasurementMapping,
  getAnnotationDisplaySet,
} from './utils/measurementServiceMappings/createMeasurementMapping';
export type {
  MeasurementContext,
  MeasurementMappingSpec,
} from './utils/measurementServiceMappings/createMeasurementMapping';
export { roiSpec } from './utils/measurementServiceMappings/roiSpec';

export default cornerstoneExtension;
export { extensionCornerstoneLog } from './log';

export { useViewportDisplaySets } from './hooks/useViewportDisplaySets';
export { useViewportSegmentations } from './hooks/useViewportSegmentations';
export { useViewportHover } from './hooks/useViewportHover';
