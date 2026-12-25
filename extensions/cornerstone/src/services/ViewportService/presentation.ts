import { Enums } from '@cornerstonejs/core';
import type { Types, PlanarViewport, VideoViewport } from '@cornerstonejs/core';

import { useLutPresentationStore } from '../../stores/useLutPresentationStore';
import { usePositionPresentationStore } from '../../stores/usePositionPresentationStore';
import type {
  DisplaySetAppearance,
  LutPresentation,
  LutPresentationProperties,
  PositionPresentation,
  Presentations,
} from '../../types/Presentation';

/** What a pane kept of its last look at its display sets, read before a mount. */
export type StoredPresentation = {
  viewReference?: Types.ViewReference;
  framing?: Types.ViewFraming;
  /** The Cornerstone viewport type that stored it. */
  viewportType?: string;
  appearances: Record<string, DisplaySetAppearance>;
  petUnits?: LutPresentation['petUnits'];
};

/**
 * A 4D reference describes the group on screen, even in a pane that follows
 * the volume. Reapplying that number would pin the pane to the old time point.
 */
function referenceForPresentation(viewport: Types.IViewport): Types.ViewReference | undefined {
  if (viewport.type === Enums.ViewportType.VOLUME_3D) {
    return undefined;
  }
  if (viewport.type === Enums.ViewportType.VIDEO) {
    return referenceOfVideoFrame(viewport as VideoViewport);
  }
  const reference = viewport.getViewReference();
  if (
    viewport.type === Enums.ViewportType.PLANAR &&
    reference?.dimensionGroupNumber !== undefined &&
    (viewport as PlanarViewport).getViewState().dimensionGroupNumber === undefined
  ) {
    const spatialReference = { ...reference };
    delete spatialReference.dimensionGroupNumber;
    return spatialReference;
  }
  return reference;
}

/**
 * The frame that a video has on display, also during a seek or playback, when
 * `getViewReference()` names the start of the played range. The index counts
 * frames, not scroll steps. The frame of reference is left out: without one in
 * the metadata it is the URL of the media, which a reload can replace.
 */
function referenceOfVideoFrame(viewport: VideoViewport): Types.ViewReference | undefined {
  const referencedImageId = viewport.getCurrentImageId();
  const sliceIndex = viewport.getImageIds().indexOf(referencedImageId);
  return sliceIndex < 0 ? undefined : { referencedImageId, sliceIndex };
}

/**
 * The presentation of a live pane: the view reference, the framing and the
 * appearance overrides of each display set it shows. A 3D view has no slice to
 * keep, only its framing.
 */
export function capturePresentation(
  viewport: Types.IViewport,
  displaySetIds: readonly string[],
  petUnits?: LutPresentation['petUnits']
): Presentations {
  const viewportType = viewport.type;
  const positionPresentation: PositionPresentation = {
    viewportType,
    viewReference: attempt(() => referenceForPresentation(viewport)),
    viewPresentation: attempt(() => viewport.getViewFraming()),
    viewportId: viewport.id,
  };
  const properties: Record<string, DisplaySetAppearance> = {};

  for (const displaySetId of displaySetIds) {
    const appearance = attempt(() => viewport.getDisplaySetAppearance(displaySetId)) as
      | DisplaySetAppearance
      | undefined;
    if (appearance && Object.keys(appearance).length) {
      properties[displaySetId] = structuredCopy(appearance);
    }
  }

  return {
    positionPresentation,
    lutPresentation: { viewportType, properties, petUnits },
  };
}

/**
 * Keeps a pane's presentation under its presentation ids. The panes of a
 * display set share its look, so a window set in one plane shows in the next.
 * A slab is a projection along the normal of its plane, so each plane keeps
 * its own.
 */
export function writePresentation(
  presentationIds: AppTypes.PresentationIds | undefined,
  presentations: Presentations
): void {
  const { positionPresentationId, lutPresentationId } = presentationIds ?? {};

  if (positionPresentationId && presentations.positionPresentation) {
    usePositionPresentationStore
      .getState()
      .setPositionPresentation(positionPresentationId, presentations.positionPresentation);
  }

  if (lutPresentationId && presentations.lutPresentation) {
    const { lutPresentationStore, setLutPresentation } = useLutPresentationStore.getState();
    const { shared, projection } = splitProjections(presentations.lutPresentation.properties);
    const projections = { ...lutPresentationStore[lutPresentationId]?.projections };
    if (positionPresentationId) {
      if (Object.keys(projection).length) {
        projections[positionPresentationId] = projection;
      } else {
        // Reset clears this plane's slab even if a different plane is saved next.
        delete projections[positionPresentationId];
      }
    }
    setLutPresentation(lutPresentationId, {
      ...presentations.lutPresentation,
      properties: shared,
      projections,
    });
  }
}

/** The window and color settings follow the display set. The projection follows the plane. */
function splitProjections(properties: LutPresentationProperties) {
  const shared: LutPresentationProperties = {};
  const projection: LutPresentationProperties = {};
  for (const [displaySetId, appearance] of Object.entries(properties)) {
    const { slabThickness, blendMode, ...rest } = appearance;
    if (Object.keys(rest).length) {
      shared[displaySetId] = rest;
    }
    if (slabThickness !== undefined || blendMode !== undefined) {
      projection[displaySetId] = {
        ...(slabThickness !== undefined && { slabThickness }),
        ...(blendMode !== undefined && { blendMode }),
      };
    }
  }
  return { shared, projection };
}

/** The presentation that a pane with these ids kept, if any. */
export function readPresentation(
  presentationIds: AppTypes.PresentationIds | undefined
): StoredPresentation | undefined {
  const { positionPresentationId, lutPresentationId } = presentationIds ?? {};
  const position = positionPresentationId
    ? usePositionPresentationStore.getState().positionPresentationStore[positionPresentationId]
    : undefined;
  const lut = lutPresentationId
    ? useLutPresentationStore.getState().lutPresentationStore[lutPresentationId]
    : undefined;

  if (!position && !lut) {
    return undefined;
  }

  const appearances = { ...lut?.properties };
  const projections = lut?.projections?.[positionPresentationId] ?? {};
  for (const [displaySetId, projection] of Object.entries(projections)) {
    appearances[displaySetId] = { ...appearances[displaySetId], ...projection };
  }

  return {
    viewReference: position?.viewReference,
    framing: position?.viewPresentation,
    viewportType: position?.viewportType,
    appearances,
    petUnits: lut?.petUnits,
  };
}

export function compatibleAppearance(
  appearance: DisplaySetAppearance | undefined,
  storedUnit: 'SUV' | 'native' | undefined,
  requestedUnit: 'SUV' | 'native' | undefined
): DisplaySetAppearance | undefined {
  if (!appearance?.voiRange || !storedUnit || !requestedUnit || storedUnit === requestedUnit) {
    return appearance;
  }
  const { voiRange, ...rest } = appearance;
  return Object.keys(rest).length ? rest : undefined;
}

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** A plain copy that holds no part of the live view. */
export function structuredCopy<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}
