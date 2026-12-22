type PaneAssignment = AppTypes.ViewportGrid.PaneAssignment;
type PaneDisplay = AppTypes.ViewportGrid.PaneDisplay;
type CollectionAccess = AppTypes.ViewportGrid.CollectionAccess;
type Grid = AppTypes.ViewportGridService;
type Segmentations = AppTypes.SegmentationService;

type SegmentationTarget = { segmentationId: string };

/**
 * The pane intent of segmentations, kept in the grid assignment of each pane
 * so that it survives a remount, a layout change or a one-up toggle:
 *
 * - `display.activeSegmentationId`: the segmentation the pane edits.
 * - `display.collections[collectionId]`: an import or a working copy, which
 *   has a collection of its own, is shown (`view`, `edit`) or left out
 *   (`hide`) of one pane.
 * - `display.scope.exclude`: a segmentation of a shared collection (the
 *   `default` collection of segmentations made from scratch) is left out of
 *   one pane.
 *
 * Every change is local to the panes it names: no data loads or unloads here.
 */

/**
 * The collection that holds this segmentation alone: an import (SEG, RTSTRUCT)
 * or a working copy. Undefined for a segmentation of a shared collection.
 */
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

/** The panes, by viewport id, whose live display lists the segmentation. */
export function getPanesShowing(segmentationService: Segmentations, segmentationId: string) {
  return segmentationService.getViewportIdsWithSegmentation(segmentationId);
}

/**
 * Replaces the display of panes in one grid commit. `update` gets the display
 * of the assignment and returns the new one, or the same object for no
 * change. The shared collections in it go back to the grid's sharing.
 *
 * @returns the viewport ids whose display changed
 */
export function updatePaneDisplays(
  viewportGridService: Grid,
  viewportIds: readonly string[],
  update: (display: PaneDisplay, pane: PaneAssignment) => PaneDisplay | undefined
): string[] {
  const changes: { viewportId: string; display: PaneDisplay }[] = [];
  for (const viewportId of new Set(viewportIds)) {
    const pane = viewportGridService.getAssignment(viewportId);
    if (!pane) {
      continue;
    }
    const before = pane.display ?? {};
    const after = update(before, pane);
    if (!after || after === before) {
      continue;
    }
    changes.push({ viewportId, display: after });
  }
  if (changes.length) {
    viewportGridService.setDisplays(changes);
  }
  return changes.map(change => change.viewportId);
}

/** Keeps the edit target of a pane in its assignment. Undefined clears it. */
export function persistActiveSegmentation(
  viewportGridService: Grid,
  viewportId: string,
  segmentationId: string | undefined
): boolean {
  return (
    updatePaneDisplays(viewportGridService, [viewportId], display => {
      if (display.activeSegmentationId === segmentationId) {
        return display;
      }
      const next = { ...display };
      if (segmentationId) {
        next.activeSegmentationId = segmentationId;
      } else {
        delete next.activeSegmentationId;
      }
      return next;
    }).length > 0
  );
}

function scopeExclusions(display: PaneDisplay): SegmentationTarget[] {
  const exclude = (display.scope as { exclude?: unknown[] } | undefined)?.exclude;
  return Array.isArray(exclude) ? (exclude as SegmentationTarget[]) : [];
}

function withScopeExclusions(display: PaneDisplay, exclude: SegmentationTarget[]): PaneDisplay {
  const { exclude: _previous, ...rules } = (display.scope ?? {}) as Record<string, unknown>;
  const scope = exclude.length ? { ...rules, exclude } : rules;
  const next: PaneDisplay = { ...display, scope };
  if (!Object.keys(scope).length) {
    delete next.scope;
  }
  return next;
}

function isExcluded(display: PaneDisplay, segmentationId: string): boolean {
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
  pane: PaneAssignment | undefined,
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
  const pane = viewportGridService.getAssignment(viewportId);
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
    // Shown at once; the assignment keeps it out of the next mount too.
    segmentationService.removeRepresentationsFromViewport(viewportId, { segmentationId });
  }
  const nextActive = wasActive
    ? findEditableInPane(segmentationService, viewportId, { except: segmentationId })
    : undefined;
  if (wasActive) {
    segmentationService.setActiveSegmentation(viewportId, nextActive);
  }
  const updated = updatePaneDisplays(viewportGridService, [viewportId], display => {
    let next = display;
    if (!collectionId && !isExcluded(display, segmentationId)) {
      next = withScopeExclusions(next, [...scopeExclusions(next), { segmentationId }]);
    }
    if (wasActive || next.activeSegmentationId === segmentationId) {
      next = { ...next };
      if (nextActive) {
        next.activeSegmentationId = nextActive;
      } else {
        delete next.activeSegmentationId;
      }
    }
    return next;
  });
  return changed || updated.length > 0 || wasActive;
}

/**
 * Shows a segmentation in one pane again after it was left out. An import is
 * shown for viewing; a working copy is shown for editing, in place of the stored
 * version of it that the pane shows.
 */
export function showInPane(
  services: { viewportGridService: Grid; segmentationService: Segmentations },
  viewportId: string,
  segmentationId: string
): boolean {
  const { viewportGridService, segmentationService } = services;
  const pane = viewportGridService.getAssignment(viewportId);
  if (!pane || !segmentationService.getSegmentation(segmentationId)) {
    return false;
  }
  const collectionId = getOwnCollectionId(segmentationService, segmentationId);
  if (collectionId) {
    const current = pane.display?.collections?.[collectionId];
    if (current && current !== 'hide') {
      return false;
    }
    const isCopy = segmentationService.getWorkingCopy(segmentationId)?.kind === 'segmentation';
    const collections = pane.display?.collections ?? {};
    if (isCopy) {
      for (const [id, shown] of Object.entries(collections)) {
        if (
          shown !== 'hide' &&
          segmentationService.isWorkingCopyOf(segmentationId, segmentationService.getImport(id))
        ) {
          viewportGridService.setCollectionAccess(viewportId, id, 'hide');
        }
      }
    } else {
      // A stored version already represented by a copy can only be opened
      // for review. Adding it here would draw both versions at once.
      const stored = segmentationService.getImport(segmentationId);
      if (
        stored &&
        segmentationService
          .getWorkingCopies({ kind: 'segmentation' })
          .some(
            copy =>
              (collections[copy.collectionId] ?? 'hide') !== 'hide' &&
              segmentationService.isWorkingCopyOf(copy.id, stored)
          )
      ) {
        return false;
      }
    }
    const access: CollectionAccess = isCopy ? 'edit' : 'view';
    viewportGridService.setCollectionAccess(viewportId, collectionId, access);
    return true;
  }
  const changed = updatePaneDisplays(viewportGridService, [viewportId], display =>
    isExcluded(display, segmentationId)
      ? withScopeExclusions(
          display,
          scopeExclusions(display).filter(target => target?.segmentationId !== segmentationId)
        )
      : display
  );
  segmentationService.addSegmentationRepresentation(viewportId, { segmentationId });
  return changed.length > 0;
}

/**
 * Removes what panes keep about a segmentation that is gone: its own
 * collection, its edit target, its drawing destination and its exclusions.
 */
export function forgetInPanes(
  viewportGridService: Grid,
  { segmentationId, collectionId }: { segmentationId?: string; collectionId?: string }
): string[] {
  const viewportIds = Array.from(viewportGridService.getState().viewports.keys());
  return updatePaneDisplays(viewportGridService, viewportIds, display => {
    let next = display;
    if (collectionId && next.collections && collectionId in next.collections) {
      const { [collectionId]: _removed, ...collections } = next.collections;
      next = { ...next, collections };
      if (!Object.keys(collections).length) {
        delete next.collections;
      }
    }
    if (collectionId && next.drawTo === collectionId) {
      next = { ...next };
      delete next.drawTo;
    }
    if (segmentationId && next.activeSegmentationId === segmentationId) {
      next = { ...next };
      delete next.activeSegmentationId;
    }
    if (segmentationId && isExcluded(next, segmentationId)) {
      next = withScopeExclusions(
        next,
        scopeExclusions(next).filter(target => target?.segmentationId !== segmentationId)
      );
    }
    return next;
  });
}
