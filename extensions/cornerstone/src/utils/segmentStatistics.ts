import { cache, displaySetRegistry, utilities, type Types } from '@cornerstonejs/core';
import type { Types as ToolTypes } from '@cornerstonejs/tools';

/** Ask about the segmentation's source when the pane fuses two volumes. */
export function statisticsGroup(
  viewport?: Types.IViewport,
  segmentation?: ToolTypes.Segmentation
): number | undefined {
  if (!viewport) return;
  const id = segmentation?.source?.displaySetId;
  const source = id && viewport.getDisplaySets?.().find(set => set.displaySetId === id);
  const volumeId =
    source &&
    ((source.options as { volumeId?: string })?.volumeId ?? displaySetRegistry?.get(id)?.volumeId);
  const volume = volumeId ? cache.getVolume(volumeId) : undefined;
  return utilities.getViewportDimensionGroup(viewport, volume);
}

/** A static study has one result. Two panes of a dynamic series may
 * need different results for the same segment at the same time. */
export function statsForGroup(stats, group?: number) {
  if (!stats || group == null) return stats;
  const { dimensionGroups, namedStats, ...shared } = stats;
  return { ...shared, namedStats: dimensionGroups?.[group]?.namedStats ?? {} };
}

/** Calculations finish independently. Merge only the values just computed. */
export function mergeNamedStats(stats, values, group?: number) {
  if (!values) return stats ?? {};
  const namedStats = { ...statsForGroup(stats, group)?.namedStats, ...values };
  if (group == null) return { ...stats, namedStats };
  const dimensionGroups = { ...stats?.dimensionGroups };
  dimensionGroups[group] = { ...dimensionGroups[group], namedStats };
  return { ...stats, dimensionGroups };
}
