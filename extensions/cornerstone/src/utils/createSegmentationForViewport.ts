import { utilities as csUtils } from '@cornerstonejs/core';
import { Enums as csToolsEnums } from '@cornerstonejs/tools';
import { promptDimensionGroupScope, type DimensionGroupScope } from './promptDimensionGroupScope';
import { updatePaneDisplays } from './segmentationPanes';

type CreateSegmentationForViewportOptions = {
  displaySetInstanceUID?: string;
  label?: string;
  segmentationId?: string;
  /** For a labelmap of a 4D series; when not set, a dialog asks the user. */
  dimensionGroupScope?: DimensionGroupScope;
};

type CreateSegmentationForViewportParams = {
  viewportId: string;
  options?: CreateSegmentationForViewportOptions;
  segmentationType: csToolsEnums.SegmentationRepresentations;
};

/** The dimension group, 1-based, that a pane shows of a 4D series. */
function shownDimensionGroupNumber(
  cornerstoneViewportService: AppTypes.CornerstoneViewportService,
  viewportId: string
): number | undefined {
  const viewport = cornerstoneViewportService?.getCornerstoneViewport(viewportId);
  try {
    return viewport?.getViewReference?.()?.dimensionGroupNumber;
  } catch {
    return undefined;
  }
}

/**
 * Creates an empty segmentation over the display set a pane draws, and makes
 * the pane edit it: it is the pane's edit target, the pane edits, and the
 * default collection, where a new segmentation goes, is editable there. The
 * choice is kept in the pane's assignment.
 *
 * A labelmap of a 4D series asks whether it applies to each dimension group
 * or to all of them; `all` makes one labelmap of the dimension group the pane
 * shows.
 */
export async function createSegmentationForViewport(
  servicesManager: AppTypes.ServicesManager,
  { viewportId, options = {}, segmentationType }: CreateSegmentationForViewportParams
): Promise<string | undefined> {
  const {
    viewportGridService,
    displaySetService,
    segmentationService,
    uiDialogService,
    cornerstoneViewportService,
  } = servicesManager.services;

  // The grid may not have the pane yet when "Add segmentation" runs early.
  const displaySetInstanceUID =
    options.displaySetInstanceUID ?? viewportGridService.getAssignment(viewportId)?.source;
  if (!displaySetInstanceUID) {
    return undefined;
  }
  const displaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID) as
    | (AppTypes.DisplaySet & { isDynamicVolume?: boolean })
    | undefined;
  if (!displaySet) {
    return undefined;
  }

  let dimensionGroupScope: DimensionGroupScope | undefined;
  let dimensionGroupNumber: number | undefined;
  const isLabelmap = segmentationType === csToolsEnums.SegmentationRepresentations.Labelmap;
  if (displaySet.isDynamicVolume && isLabelmap) {
    // An `await` inside `??` trips the regenerator transform of the build.
    dimensionGroupScope = options.dimensionGroupScope;
    if (!dimensionGroupScope) {
      dimensionGroupScope = await promptDimensionGroupScope(uiDialogService);
    }
    if (!dimensionGroupScope) {
      return undefined;
    }
    // The pane can show another series after the dialog closes.
    if (
      !options.displaySetInstanceUID &&
      viewportGridService.getAssignment(viewportId)?.source !== displaySetInstanceUID
    ) {
      return undefined;
    }
    if (dimensionGroupScope === 'all') {
      dimensionGroupNumber = shownDimensionGroupNumber(cornerstoneViewportService, viewportId);
    }
  }

  const creation = {
    label: options.label,
    segmentationId: options.segmentationId || csUtils.uuidv4(),
    labelIsGenerated: !options.label,
    ...(dimensionGroupScope ? { dimensionGroupScope } : {}),
    ...(dimensionGroupNumber ? { dimensionGroupNumber } : {}),
  };

  const segmentationId = await (isLabelmap
    ? segmentationService.createLabelmapForDisplaySet(displaySet, creation)
    : segmentationService.createContourForDisplaySet(displaySet, creation));

  await segmentationService.addSegmentationRepresentation(viewportId, {
    segmentationId,
    type: segmentationType,
  });
  segmentationService.setActiveSegmentation(viewportId, segmentationId);
  updatePaneDisplays(viewportGridService, [viewportId], display => {
    const next = { ...display, activeSegmentationId: segmentationId, editing: true };
    const access = display.collections?.default;
    if (access && access !== 'edit') {
      next.collections = { ...display.collections, default: 'edit' };
    }
    return next;
  });

  return segmentationId;
}
