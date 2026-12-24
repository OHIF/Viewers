import { Enums as CoreEnums, Types, getEnabledElementByViewportId } from '@cornerstonejs/core';
import {
  SynchronizerManager,
  Synchronizer,
  Enums,
  Types as ToolsTypes,
} from '@cornerstonejs/tools';

import { isAnyDisplaySetCommon } from '../../utils/isAnyDisplaySetCommon';
import { isVolume3DViewportType } from '../../utils/getLegacyViewportType';

const { createSynchronizer } = SynchronizerManager;
const { SEGMENTATION_REPRESENTATION_MODIFIED } = Enums.Events;
const { BlendModes } = CoreEnums;

export default function createHydrateSegmentationSynchronizer(
  synchronizerName: string,
  { servicesManager, ...options }: { servicesManager: AppTypes.ServicesManager; options }
): Synchronizer {
  const stackImageSynchronizer = createSynchronizer(
    synchronizerName,
    SEGMENTATION_REPRESENTATION_MODIFIED,
    (synchronizerInstance, sourceViewport, targetViewport, sourceEvent) => {
      return segmentationRepresentationModifiedCallback(
        synchronizerInstance,
        sourceViewport,
        targetViewport,
        sourceEvent,
        { servicesManager, options }
      );
    },
    {
      eventSource: 'eventTarget',
    }
  );

  return stackImageSynchronizer;
}

/**
 * This method will add the segmentation representation to any target viewports having:
 *
 * 1. the same FrameOfReferenceUID (FOR) as the segmentation representation, or
 * 2. a shared DisplaySet with the source viewport when no FOR is present.
 */
const segmentationRepresentationModifiedCallback = async (
  synchronizerInstance: Synchronizer,
  sourceViewport: Types.IViewportId,
  targetViewport: Types.IViewportId,
  sourceEvent: Event,
  { servicesManager, options }: { servicesManager: AppTypes.ServicesManager; options: unknown }
) => {
  const event = sourceEvent as ToolsTypes.EventTypes.SegmentationRepresentationModifiedEventType;

  const { segmentationId, type: segmentationRepresentationType } = event.detail;
  const { segmentationService, cornerstoneViewportService, displaySetService } =
    servicesManager.services;

  const targetViewportId = targetViewport.viewportId;
  const sourceViewportId = sourceViewport.viewportId;

  const { viewport } = getEnabledElementByViewportId(targetViewportId);
  const sourceViewportInfo = cornerstoneViewportService.getViewportInfo(sourceViewportId);
  const targetViewportInfo = cornerstoneViewportService.getViewportInfo(targetViewportId);

  const sourceDisplaySetUIDs = extractDisplaySetUIDs(sourceViewportInfo);
  const targetDisplaySetUIDs = extractDisplaySetUIDs(targetViewportInfo);

  const sharedDisplaySetExists = isAnyDisplaySetCommon(sourceDisplaySetUIDs, targetDisplaySetUIDs);

  const targetFrameOfReferenceUID = viewport.getFrameOfReferenceUID();
  const sourceFrameOfReferenceUID =
    getEnabledElementByViewportId(sourceViewportId)?.viewport?.getFrameOfReferenceUID();

  if (!sharedDisplaySetExists && !targetFrameOfReferenceUID) {
    return;
  }

  if (!sharedDisplaySetExists && targetFrameOfReferenceUID !== sourceFrameOfReferenceUID) {
    return;
  }

  // Ensure the segmentation representation aligns with the target viewport type
  const is3D = isVolume3DViewportType(viewport);
  const requestedRepresentation =
    segmentationRepresentationType as Enums.SegmentationRepresentations;
  const { Surface, Labelmap } = Enums.SegmentationRepresentations;

  const type: Enums.SegmentationRepresentations = is3D
    ? Surface
    : requestedRepresentation && requestedRepresentation !== Surface
      ? requestedRepresentation
      : Labelmap;

  const hasLabelmapData = Boolean(
    segmentationService.getSegmentation?.(segmentationId)?.representationData?.[Labelmap]
  );

  if (
    !sharedDisplaySetExists &&
    (type === Labelmap || requestedRepresentation === Labelmap || hasLabelmapData)
  ) {
    const sourceDisplaySets = sourceDisplaySetUIDs
      .map(uid => displaySetService?.getDisplaySetByUID(uid))
      .filter(Boolean);
    const targetDisplaySets = targetDisplaySetUIDs
      .map(uid => displaySetService?.getDisplaySetByUID(uid))
      .filter(Boolean);

    const hasKnownNonReconstructable = (displaySets: Array<{ isReconstructable?: boolean }>) =>
      displaySets.some(ds => typeof ds.isReconstructable === 'boolean') &&
      !displaySets.some(ds => ds.isReconstructable === true);

    const hasNonReconstructableSource = hasKnownNonReconstructable(sourceDisplaySets);
    const hasNonReconstructableTarget = hasKnownNonReconstructable(targetDisplaySets);

    if (
      hasNonReconstructableSource ||
      hasNonReconstructableTarget ||
      segmentationService.isSegmentationReconstructable?.(segmentationId) === false
    ) {
      return;
    }
  }

  const targetViewportRepresentation = segmentationService.getSegmentationRepresentations(
    targetViewportId,
    { segmentationId }
  );

  if (targetViewportRepresentation.length > 0) {
    return;
  }

  await segmentationService.addSegmentationRepresentation(targetViewportId, {
    segmentationId,
    type,
    config: {
      blendMode:
        viewport?.getBlendMode?.() === 1 ? BlendModes.LABELMAP_EDGE_PROJECTION_BLEND : undefined,
    },
  });
};

/**
 * Extracts the displaySetInstanceUIDs from a viewportInfo.
 */
function extractDisplaySetUIDs(viewportInfo) {
  return viewportInfo.getViewportData().data.map(ds => ds.displaySetInstanceUID);
}
