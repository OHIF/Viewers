import { segmentation } from '@cornerstonejs/tools';

type ViewportContent = AppTypes.ViewportGrid.ViewportContent;
type ViewportDisplay = AppTypes.ViewportGrid.ViewportDisplay;
type CollectionAccess = AppTypes.ViewportGrid.CollectionAccess;
type Grid = AppTypes.ViewportGridService;
type Segmentations = AppTypes.SegmentationService;

type SegmentationTarget = { segmentationId: string };

/**
 * The pane intent of segmentations, kept in the grid content of each pane
 * so that it survives a remount, a layout change or a one-up toggle:
 *
 * - `display.activeSegmentationId`: the segmentation the pane edits.
 * - `display.collections[collectionId]`: access to a SEG or RTSTRUCT.
 * - `display.scope.exclude`: a segmentation of a shared collection (the
 *   `default` collection of segmentations made from scratch) is left out of
 *   one pane.
 *
 * Every change is local to the panes it names: no data loads or unloads here.
 */

/** An import has its own collection. New segmentations can share one. */
export function getOwnCollectionId(
  segmentationService: Segmentations,
  segmentationId: string
): string | undefined {
  const segmentation = segmentationService.getSegmentation(segmentationId);
  const collectionId = segmentation?.collectionId;
  if (!collectionId || collectionId === 'default') {
    return undefined;
  }
  const others = segmentationService
    .getSegmentations()
    .some(item => item.segmentationId !== segmentationId && item.collectionId === collectionId);
  return others ? undefined : collectionId;
}

function scopeExclusions(display: ViewportDisplay): SegmentationTarget[] {
  const exclude = (display.scope as { exclude?: unknown[] } | undefined)?.exclude;
  return Array.isArray(exclude) ? (exclude as SegmentationTarget[]) : [];
}

function withScopeExclusions(display: ViewportDisplay, exclude: SegmentationTarget[]) {
  const { exclude: _previous, ...rules } = (display.scope ?? {}) as Record<string, unknown>;
  const scope = exclude.length ? { ...rules, exclude } : rules;
  return Object.keys(scope).length ? scope : undefined;
}

function isExcluded(display: ViewportDisplay, segmentationId: string): boolean {
  return scopeExclusions(display).some(
    target => target?.segmentationId === segmentationId && !('segmentIndex' in target)
  );
}

/**
 * Whether a pane leaves the segmentation out by its own choice: its
 * collection is hidden there, or its scope excludes it.
 */
export function isRemovedFromPane(
  segmentationService: Segmentations,
  pane: ViewportContent | undefined,
  segmentationId: string
): boolean {
  if (!pane?.display) {
    return false;
  }
  const collectionId = getOwnCollectionId(segmentationService, segmentationId);
  if (collectionId && pane.display.collections?.[collectionId] === 'hide') {
    return true;
  }
  return isExcluded(pane.display, segmentationId);
}

/**
 * The first segmentation that a pane lists and can edit, other than `except`:
 * the edit target that replaces one that leaves the pane.
 */
export function findEditableInPane(
  segmentationService: Segmentations,
  viewportId: string,
  { except, type }: { except?: string; type?: string } = {}
): string | undefined {
  return segmentationService
    .getSegmentationRepresentations(viewportId)
    .find(
      row =>
        row.segmentationId !== except &&
        (!type || row.type === type) &&
        row.mode === 'edit' &&
        !row.readOnly
    )?.segmentationId;
}

/**
 * Leaves a segmentation out of one pane: its own collection is hidden there
 * (through the grid, as Remove of the overlay menu does: hiding the collection
 * a pane reviews also ends that review), or the pane's scope excludes it. The
 * data and the other panes are untouched. When it was the pane's edit target,
 * the first other editable segmentation of the pane takes its place, or none.
 */
export function removeFromPane(
  services: { viewportGridService: Grid; segmentationService: Segmentations },
  viewportId: string,
  segmentationId: string
): boolean {
  const { viewportGridService, segmentationService } = services;
  const pane = viewportGridService.get(viewportId);
  if (!pane) {
    return false;
  }
  const collectionId = getOwnCollectionId(segmentationService, segmentationId);
  const wasActive =
    segmentationService.getActiveSegmentation(viewportId)?.segmentationId === segmentationId;
  let changed = false;
  if (collectionId) {
    changed = pane.display?.collections?.[collectionId] !== 'hide';
    if (changed) {
      viewportGridService.setCollectionAccess(viewportId, collectionId, 'hide');
    }
  } else {
    // Shown at once; the content keeps it out of the next mount too.
    segmentationService.removeRepresentationsFromViewport(viewportId, { segmentationId });
  }
  const nextActive = wasActive
    ? findEditableInPane(segmentationService, viewportId, { except: segmentationId })
    : undefined;
  if (wasActive) {
    segmentationService.setActiveSegmentation(viewportId, nextActive);
  }
  if (!collectionId && !isExcluded(pane.display ?? {}, segmentationId)) {
    const display = pane.display ?? {};
    viewportGridService.update(viewportId, {
      display: {
        scope: withScopeExclusions(display, [...scopeExclusions(display), { segmentationId }]),
      },
    });
    return true;
  }
  if (!wasActive && pane.display?.activeSegmentationId === segmentationId) {
    viewportGridService.update(viewportId, { display: { activeSegmentationId: undefined } });
  }
  return changed || wasActive;
}

/** Restore the segmentation in just this viewport, respecting its access. */
export function showInPane(
  services: { viewportGridService: Grid; segmentationService: Segmentations },
  viewportId: string,
  segmentationId: string
): boolean {
  const { viewportGridService, segmentationService } = services;
  const pane = viewportGridService.get(viewportId);
  if (!pane || !segmentationService.getSegmentation(segmentationId)) {
    return false;
  }
  const collectionId = getOwnCollectionId(segmentationService, segmentationId);
  if (collectionId) {
    const current = pane.display?.collections?.[collectionId];
    if (current && current !== 'hide') {
      return false;
    }
    const access: CollectionAccess =
      segmentation.get(segmentationId)?.isReadOnly || viewportGridService.isLocked(viewportId)
        ? 'view'
        : 'edit';
    viewportGridService.setCollectionAccess(viewportId, collectionId, access);
    return true;
  }
  const display = pane.display ?? {};
  const changed = isExcluded(display, segmentationId);
  if (changed) {
    viewportGridService.update(viewportId, {
      display: { scope: withoutExclusion(display, segmentationId) },
    });
  }
  segmentationService.addSegmentationRepresentation(viewportId, { segmentationId });
  return changed;
}

function withoutExclusion(display: ViewportDisplay, segmentationId: string) {
  const exclude = scopeExclusions(display).filter(
    target => target?.segmentationId !== segmentationId
  );
  return withScopeExclusions(display, exclude);
}

/** Drop references to a deleted segmentation from all live viewports. */
export function forgetInPanes(grid: Grid, segmentationId: string): void {
  for (const viewportId of grid.getState().viewports.keys()) {
    const display = grid.get(viewportId)?.display;
    if (!display) {
      continue;
    }
    const active = display.activeSegmentationId === segmentationId;
    const excluded = isExcluded(display, segmentationId);
    if (active || excluded) {
      grid.update(viewportId, {
        display: {
          ...(active && { activeSegmentationId: undefined }),
          ...(excluded && { scope: withoutExclusion(display, segmentationId) }),
        },
      });
    }
  }
}
