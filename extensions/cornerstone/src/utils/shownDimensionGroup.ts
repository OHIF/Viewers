import { cache, utilities as csUtils, type Types } from '@cornerstonejs/core';

/**
 * The dimension group, 1-based, that a pane shows of a display set.
 *
 * A fusion pane draws a 4D series as a layer, and the view reference of the
 * pane is that of the series below. So a display set with a volume is asked
 * for by its volume, as Cornerstone's own statistics do. Without a volume, a
 * stack or a video, the view reference tells it, unless it names another
 * display set.
 */
export function getShownDimensionGroup(
  viewport: Types.IViewport | undefined,
  { displaySetId, volumeId }: { displaySetId?: string; volumeId?: string }
): number | undefined {
  if (!viewport) {
    return undefined;
  }
  const volume = volumeId ? cache.getVolume(volumeId) : undefined;
  try {
    if (volume) {
      return csUtils.getViewportDimensionGroup(viewport, volume);
    }
    const reference = viewport.getViewReference?.();
    return !displaySetId || !reference?.displaySetId || reference.displaySetId === displaySetId
      ? reference?.dimensionGroupNumber
      : undefined;
  } catch {
    return undefined;
  }
}
