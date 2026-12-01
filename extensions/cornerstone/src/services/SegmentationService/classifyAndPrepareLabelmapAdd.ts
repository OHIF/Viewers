import { type Types as csTypes } from '@cornerstonejs/core';
import { Enums as csToolsEnums, segmentation as cstSegmentation } from '@cornerstonejs/tools';
import { isVolumeViewport3D } from '../../utils/viewportTypeGuards';

const { Surface: SURFACE } = csToolsEnums.SegmentationRepresentations;
const {
  state: { updateLabelmapSegmentationImageReferences },
} = cstSegmentation;

/**
 * Result of classifying a labelmap add: the representation type to actually use.
 */
export interface LabelmapAddClassification {
  representationTypeToUse: csToolsEnums.SegmentationRepresentations;
}

/**
 * Decides how a LABELMAP representation is added to a viewport. Called only
 * inside the LABELMAP gate of `addSegmentationRepresentation` (CONTOUR and
 * SURFACE never reach here).
 *
 * A planar viewport renders a labelmap IN PLACE, whatever it draws: a labelmap
 * of its own images is paired with them (by reference, then by plane), and a
 * labelmap of other images of its frame of reference is cut at the plane of
 * the image on display, so the viewport is never recreated as a volume
 * viewport. A labelmap that is asked for on a 3D viewport is added as a
 * surface.
 */
export async function classifyAndPrepareLabelmapAdd(
  csViewport: csTypes.IViewport,
  viewportId: string,
  segmentationId: string,
  representationType: csToolsEnums.SegmentationRepresentations
): Promise<LabelmapAddClassification> {
  if (isVolumeViewport3D(csViewport)) {
    return { representationTypeToUse: SURFACE };
  }

  updateLabelmapSegmentationImageReferences(viewportId, segmentationId);

  return { representationTypeToUse: representationType };
}
