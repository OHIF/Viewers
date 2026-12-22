import {
  cache,
  Enums,
  eventTarget,
  utilities as csUtils,
  type StreamingDynamicImageVolume,
  type Types,
} from '@cornerstonejs/core';

/** A 4D volume: a volume of the dynamic volume loader, which loads by dimension group. */
export type DynamicVolume = StreamingDynamicImageVolume;

type PaneAssignment = AppTypes.ViewportGrid.PaneAssignment;
type GridViewports = AppTypes.ViewportGrid.Viewports;

/** Whether a display set is a 4D series, which its image handler splits into dimension groups. */
export function isDynamicDisplaySet(displaySet: AppTypes.DisplaySet | undefined): boolean {
  return !!displaySet?.isDynamicVolume;
}

/** Prefer the 4D source of the active pane, including a fusion layer or the
 * source of a computed image. Do not select an arbitrary series when the
 * active study contains more than one 4D series. */
export function selectDynamicDisplaySet(
  catalog: AppTypes.DisplaySet[],
  assignment?: PaneAssignment
): AppTypes.DisplaySet | undefined {
  const ids = [assignment?.source, ...(assignment?.layers?.map(layer => layer.displaySetId) ?? [])];
  const shown = catalog.filter(row => ids.includes(row.displaySetInstanceUID));
  const dynamic = catalog.filter(isDynamicDisplaySet);
  const visible = dynamic.filter(row =>
    shown.some(
      source =>
        source === row || source.referencedDisplaySetInstanceUID === row.displaySetInstanceUID
    )
  );
  if (visible.length) {
    return visible.length === 1 ? visible[0] : undefined;
  }
  const study = shown.find(
    row => row.displaySetInstanceUID === assignment?.source
  )?.StudyInstanceUID;
  const candidates = study ? dynamic.filter(row => row.StudyInstanceUID === study) : dynamic;
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * The 4D series that a segmentation was drawn over: the display set of its
 * source, or the 4D series of the computed image that it was drawn over.
 * Undefined for a segmentation of another series, so that each 4D series is
 * sampled with its own segmentations only.
 */
export function getSegmentationDynamicDisplaySet(
  segmentation: { source?: { displaySetId?: string } } | undefined,
  getDisplaySetByUID: (displaySetInstanceUID: string) => AppTypes.DisplaySet | undefined
): AppTypes.DisplaySet | undefined {
  const sourceId = segmentation?.source?.displaySetId;
  const source = sourceId ? getDisplaySetByUID(sourceId) : undefined;
  if (isDynamicDisplaySet(source)) {
    return source;
  }
  const referencedId = source?.referencedDisplaySetInstanceUID;
  const referenced = referencedId ? getDisplaySetByUID(referencedId) : undefined;
  return isDynamicDisplaySet(referenced) ? referenced : undefined;
}

/**
 * The cached dynamic volume of a 4D display set: the volume that its
 * registration names, made when a pane mounts the display set.
 */
export function getDynamicVolume(
  displaySet: AppTypes.DisplaySet | undefined
): DynamicVolume | undefined {
  const volumeId = displaySet?.volumeId;
  const volume = volumeId ? cache.getVolume(volumeId) : undefined;
  return volume?.isDynamicVolume?.() ? (volume as unknown as DynamicVolume) : undefined;
}

/** The dimension groups of a 4D volume, 1 to `numDimensionGroups`. */
export function allDimensionGroups(volume: Types.IDynamicImageVolume): number[] {
  return Array.from({ length: volume.numDimensionGroups }, (_, index) => index + 1);
}

/**
 * The dimension groups of a 4D volume that have not loaded yet, of the
 * groups given, or of every group.
 */
export function getUnloadedDimensionGroups(
  volume: DynamicVolume,
  dimensionGroupNumbers: number[] = allDimensionGroups(volume)
): number[] {
  return dimensionGroupNumbers.filter(group => !volume.isDimensionGroupLoaded(group));
}

/**
 * The dimension groups of a 4D volume that cannot be read now, of the groups
 * given, or of every group: a group that has not loaded, and a group that
 * loaded but of which the cache no longer holds every image at the size of
 * the volume. A reader takes the values of a group from those images, so only
 * a group that this leaves out gives its true values; an image that is missing
 * reads as zeros.
 */
export function getMissingDimensionGroups(
  volume: DynamicVolume,
  dimensionGroupNumbers: number[] = allDimensionGroups(volume)
): number[] {
  const [columns, rows] = volume.dimensions;
  return dimensionGroupNumbers.filter(
    group =>
      !volume.isDimensionGroupLoaded(group) ||
      volume.getDimensionGroupImageIds(group).some(imageId => {
        const image = cache.getImage(imageId);
        return !image || image.columns !== columns || image.rows !== rows;
      })
  );
}

/**
 * Join the current load, if any, until completion or cancellation. Callers
 * check the groups they need afterwards, since an image may have failed or
 * left the cache. Canceling a wait leaves the shared volume loading.
 */
export function whenDynamicVolumeLoaded(
  volume: DynamicVolume,
  signal?: AbortSignal
): Promise<void> | undefined {
  if (signal?.aborted || !getUnloadedDimensionGroups(volume).length) {
    return Promise.resolve();
  }
  if (!volume.loadStatus?.loading) {
    return undefined;
  }

  const cancelled = Enums.Events.IMAGE_VOLUME_LOADING_CANCELLED;
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      eventTarget.removeEventListener(cancelled, onCancel);
      signal?.removeEventListener('abort', finish);
    };
    const finish = () => {
      cleanup();
      resolve();
    };
    const onCancel = (event: Event) => {
      if ((event as CustomEvent<{ volumeId: string }>).detail?.volumeId === volume.volumeId) {
        finish();
      }
    };
    signal?.addEventListener('abort', finish, { once: true });
    eventTarget.addEventListener(cancelled, onCancel);
    try {
      volume.load(finish);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

/** The dimension group that a viewport has chosen for itself, or undefined when it follows the volume. */
export function getOwnDimensionGroup(
  viewport: Types.IViewport | undefined,
  volume: Types.IDynamicImageVolume
): number | undefined {
  const group = (viewport?.getViewState?.() as { dimensionGroupNumber?: number } | undefined)
    ?.dimensionGroupNumber;
  return Number.isInteger(group) && group >= 1 && group <= volume.numDimensionGroups
    ? group
    : undefined;
}

/** The dimension group that a viewport shows: its own, else the one of the volume. */
export function getShownDimensionGroup(
  viewport: Types.IViewport | undefined,
  volume: Types.IDynamicImageVolume
): number {
  return (
    (viewport ? csUtils.getViewportDimensionGroup(viewport, volume) : undefined) ??
    volume.dimensionGroupNumber
  );
}

/**
 * Shows a dimension group in a viewport the way the viewport takes it: a
 * viewport pinned to a group of its own moves alone; a viewport that follows
 * the volume moves the shared group, and with it every viewport that follows
 * the volume too.
 */
export function showDimensionGroup(
  viewport: Types.IViewport | undefined,
  volume: Types.IDynamicImageVolume,
  dimensionGroupNumber: number
): void {
  if (
    !Number.isInteger(dimensionGroupNumber) ||
    dimensionGroupNumber < 1 ||
    dimensionGroupNumber > volume.numDimensionGroups
  ) {
    return;
  }
  if (viewport && getOwnDimensionGroup(viewport, volume) !== undefined) {
    viewport.setViewState({ dimensionGroupNumber });
    viewport.render();
    return;
  }
  volume.dimensionGroupNumber = dimensionGroupNumber;
}

/** Whether a pane draws a display set, as its source or as a layer. */
export function paneShows(assignment: PaneAssignment | undefined, displaySetId: string): boolean {
  return (
    !!assignment &&
    (assignment.source === displaySetId ||
      !!assignment.layers?.some(layer => layer.displaySetId === displaySetId))
  );
}

/**
 * The pane of the grid to open a display set in, in place of `displaySetId`:
 * the active pane when it draws that display set, else the first pane that
 * does. Undefined when no pane draws it.
 */
export function findPaneShowing(
  viewports: GridViewports,
  displaySetId: string,
  activeViewportId?: string | null
): string | undefined {
  const active = activeViewportId ? viewports.get(activeViewportId) : undefined;
  if (paneShows(active?.assignment, displaySetId)) {
    return active.viewportId;
  }
  for (const pane of viewports.values()) {
    if (paneShows(pane.assignment, displaySetId)) {
      return pane.viewportId;
    }
  }
  return undefined;
}
