import type {
  CollectionShare,
  GridViewport,
  PaneAssignment,
  PaneDisplay,
} from '../../types/ViewportGridType';

type Review = NonNullable<GridViewport['reviewId']>;
type Edit = {
  collectionId: string;
  drawTo?: string;
  activeSegmentationId?: string;
};

/**
 * All projections of one explicit open share a review. Remember only a choice to
 * edit its copy or leave it. Each pane keeps its own visibility, scope and view.
 * A fresh open, even of the same object, gets an independent key. Once no layout
 * or history entry has that key, there is nothing for the grid to retain.
 */
export default class PaneReviews {
  private choices = new WeakMap<Review, Edit | 'closed'>();

  constructor(private shares: ReadonlyMap<string, CollectionShare>) {}

  reset() {
    this.choices = new WeakMap();
  }

  close(review: Review) {
    this.choices.set(review, 'closed');
  }

  /** A visibility change in one projection does not end the edit in the others. */
  hide(pane: GridViewport, panes: Iterable<GridViewport>, collectionId: string) {
    const choice = this.choices.get(pane.reviewId);
    if (!choice || choice === 'closed' || choice.collectionId !== collectionId) {
      return;
    }
    for (const other of panes) {
      if (
        other.viewportId !== pane.viewportId &&
        other.reviewId === pane.reviewId &&
        other.assignment?.display?.collections?.[collectionId] === 'edit'
      ) {
        return;
      }
    }
    this.choices.delete(pane.reviewId);
  }

  remember(pane: GridViewport) {
    const { reviewId: review, assignment } = pane;
    if (!review || !assignment?.opened || !assignment.display?.editing) {
      return;
    }
    const { drawTo, activeSegmentationId, collections } = assignment.display;
    const collectionId = drawTo ?? activeSegmentationId;
    const copy = this.shares.get(collectionId);
    if (
      copy?.replaces &&
      copy.displaySetId === assignment.opened &&
      collections?.[collectionId] === 'edit'
    ) {
      this.choices.set(review, {
        collectionId,
        drawTo: drawTo === collectionId ? collectionId : undefined,
        activeSegmentationId: activeSegmentationId === collectionId ? collectionId : undefined,
      });
    }
  }

  /** Apply to an older layout, including one reached through another study. */
  restore(assignment: PaneAssignment, review: Review): PaneAssignment {
    const choice = this.choices.get(review);
    if (!choice || !assignment.opened) {
      return assignment;
    }
    if (choice === 'closed') {
      return this.end(assignment);
    }
    if (assignment.display?.editing !== false) {
      return assignment;
    }
    return this.withEdit(assignment, choice);
  }

  /** Re-opening the underlying source leaves the shared findings visible. */
  end(assignment: PaneAssignment): PaneAssignment {
    const display = { ...assignment.display };
    if (display.editing === false) {
      delete display.editing;
      const id = assignment.opened;
      if (this.shares.has(id) && display.collections?.[id] === 'view') {
        display.collections = { ...display.collections };
        delete display.collections[id];
      }
    }
    return { ...assignment, opened: undefined, display };
  }

  /** A review of a stored collection must not inherit the editable replacement. */
  openCollection(
    assignment: PaneAssignment,
    displaySetId: string,
    collectionId: string,
    access: CollectionShare['access'],
    editing: boolean
  ): PaneAssignment {
    const collections = { ...assignment.display?.collections, [collectionId]: access };
    const display = { ...assignment.display, collections, editing };
    if (!editing) {
      // An edit can outlive its catalog row. It has no share to remove
      // below when this pane is used for a new read-only review.
      const target = display.drawTo ?? display.activeSegmentationId;
      if (
        !assignment.opened &&
        assignment.display?.editing &&
        target &&
        target !== 'default' &&
        target !== collectionId
      ) {
        delete collections[target];
      }
      delete display.activeSegmentationId;
      delete display.drawTo;
      for (const share of this.shares.values()) {
        if (share.replaces === collectionId) {
          delete collections[share.collectionId];
        }
      }
    }
    return { ...assignment, opened: displaySetId, display };
  }

  /** Keep a pane's filters even when it has hidden the review itself. Do
   * not carry access grants or drawing targets over to an unrelated source. */
  keepVisibility(from: PaneAssignment, to: PaneAssignment): PaneAssignment {
    const scope = from.display?.scope;
    const hidden = Object.entries(from.display?.collections ?? {}).filter(
      ([, access]) => access === 'hide'
    );
    if (!scope && !hidden.length) {
      return to;
    }
    const display: PaneDisplay = { ...to.display };
    if (scope) {
      display.scope = scope;
    }
    if (hidden.length) {
      display.collections = { ...display.collections, ...Object.fromEntries(hidden) };
    }
    return { ...to, display };
  }

  /** Move an existing review within its references. Each projection keeps its own access. */
  followFinding(
    from: PaneAssignment,
    to: PaneAssignment,
    collectionId: string | undefined,
    isEligible: (share: CollectionShare) => boolean
  ): PaneAssignment | undefined {
    const { display, opened } = from;
    if (!opened || !display) {
      return;
    }
    const readOnly = display.editing === false;
    const id = readOnly ? opened : display.drawTo;
    if (!id || (collectionId && collectionId !== id) || to.display?.collections?.[id] === 'hide') {
      return;
    }
    const share = this.shares.get(id);
    if (
      !share ||
      share.displaySetId !== opened ||
      !share.sourceDisplaySetIds.includes(to.source) ||
      !isEligible(share)
    ) {
      return;
    }
    if (readOnly) {
      if (!share.replaces && display.collections?.[id] === 'view') {
        return this.openCollection(to, opened, id, 'view', false);
      }
      return;
    }
    if (
      share.replaces &&
      display.editing &&
      display.collections?.[id] === 'edit' &&
      !display.activeSegmentationId &&
      to.display?.editing !== false
    ) {
      return this.withEdit({ ...to, opened }, { collectionId: id, drawTo: id });
    }
  }

  private withEdit(assignment: PaneAssignment, edit: Edit): PaneAssignment {
    const { collectionId, drawTo, activeSegmentationId } = edit;
    const copy = this.shares.get(collectionId);
    const { display } = assignment;
    if (
      !copy?.replaces ||
      copy.displaySetId !== assignment.opened ||
      display?.collections?.[collectionId] === 'hide'
    ) {
      return assignment;
    }
    const next: PaneDisplay = {
      ...display,
      collections: { ...display?.collections, [copy.replaces]: 'hide', [collectionId]: 'edit' },
      editing: true,
      ...(drawTo && { drawTo }),
      ...(activeSegmentationId && { activeSegmentationId }),
    };
    return { ...assignment, display: next };
  }
}
