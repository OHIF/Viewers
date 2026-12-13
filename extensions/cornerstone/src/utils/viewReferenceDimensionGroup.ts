import { cache } from '@cornerstonejs/core';
import { getPlanarOr3DViewport } from './viewportTypeGuards';
import type { Types } from '@cornerstonejs/core';

type ViewportWithVolume = Types.IViewport & { getVolumeId?: () => string | undefined };

/** An unconfigured pane follows the volume. A number in view state makes
 * this pane independent, including during playback and measurement jumps. */
export function localGroup(viewport: Types.IViewport): number | undefined {
  return (viewport?.getViewState?.() as { dimensionGroupNumber?: number })?.dimensionGroupNumber;
}

/** Prefer the first dynamic layer, including a PET over a static CT. */
export function dynamicVolume(viewport: Types.IViewport): Types.IDynamicImageVolume | undefined {
  for (const id of getPlanarOr3DViewport(viewport)?.getVolumeIds?.() ?? []) {
    const volume = cache.getVolume(id);
    if (volume?.isDynamicVolume?.()) return volume as Types.IDynamicImageVolume;
  }
}

export function selectGroup(viewport: Types.IViewport, group: number) {
  const volume = dynamicVolume(viewport);
  if (!volume || !Number.isInteger(group) || group < 1 || group > volume.numDimensionGroups) return;
  if (localGroup(viewport) !== undefined) viewport.setViewState({ dimensionGroupNumber: group });
  else volume.dimensionGroupNumber = group;
}

/** Forward an explicit jump to all followers of a shared volume. */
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

/** Change a private group locally. A shared jump moves the volume and
 * passes only the spatial reference on, keeping the pane synchronized. */
export function navigateToReference(
  viewport: ViewportWithVolume,
  viewReference: Types.ViewReference
): void {
  if (localGroup(viewport) !== undefined || viewReference?.dimensionGroupNumber === undefined) {
    viewport.setViewReference(viewReference);
    return;
  }
  viewport.setViewReference(
    giveDimensionGroupToVolume(
      viewReference,
      dynamicVolume(viewport)?.volumeId ?? viewport.getVolumeId?.()
    )
  );
}
