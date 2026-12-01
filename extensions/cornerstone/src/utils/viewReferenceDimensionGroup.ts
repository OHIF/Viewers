import { cache } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

type ViewportWithVolume = Types.IViewport & { getVolumeId?: () => string | undefined };

/**
 * Gives the dimension group of a view reference to its dynamic volume
 * (`volume.dimensionGroupNumber`) and returns the reference without it.
 *
 * Since Cornerstone3D 6.0 a planar viewport keeps the dimension group of a
 * reference that it is given as its own, and stops following the dimension
 * group of the volume, which OHIF's cine and dimension group slider move.
 * OHIF has no control for a dimension group per viewport, so no viewport gets
 * one: every viewport of a 4D volume shows the dimension group of the volume,
 * and a reference moves the volume, as in OHIF 3.13. The volume is the one
 * that the reference names, else `volumeId`. A number that the volume does
 * not have moves nothing.
 */
export function giveDimensionGroupToVolume(
  viewReference: Types.ViewReference | undefined,
  volumeId?: string
): Types.ViewReference | undefined {
  if (viewReference?.dimensionGroupNumber === undefined) {
    return viewReference;
  }

  const { dimensionGroupNumber, ...reference } = viewReference;
  const id = reference.volumeId ?? volumeId;
  const volume = id ? (cache.getVolume(id) as Types.IDynamicImageVolume | undefined) : undefined;

  if (
    volume?.isDynamicVolume?.() &&
    Number.isInteger(dimensionGroupNumber) &&
    dimensionGroupNumber >= 1 &&
    dimensionGroupNumber <= volume.numDimensionGroups
  ) {
    volume.dimensionGroupNumber = dimensionGroupNumber;
  }

  return reference;
}

/**
 * Shows a view reference on a viewport, with its dimension group given to
 * the volume of the viewport and not to the viewport
 * (`giveDimensionGroupToVolume`).
 */
export function setViewReferenceOnVolumeDimensionGroup(
  viewport: ViewportWithVolume,
  viewReference: Types.ViewReference
): void {
  viewport.setViewReference(giveDimensionGroupToVolume(viewReference, viewport.getVolumeId?.()));
}
