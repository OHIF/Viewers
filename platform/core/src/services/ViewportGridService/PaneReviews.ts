import type {
  CollectionShare,
  GridViewport,
  PaneAssignment,
  PaneBeforeReview,
  PaneDisplay,
  PaneReview,
} from '../../types/ViewportGridType';

type Edit = {
  collectionId: string;
  drawTo?: string;
  activeSegmentationId?: string;
};

/**
 * - `closed`: the pane returned to what it showed before the review.
 * - `ended`: the images of the review stayed, without the review.
 */
type Outcome = 'closed' | 'ended';

/** The findings that a pane shows read-only because they were opened in it. */
export function getReviewedFindings(pane: GridViewport | undefined): string | undefined {
  const assignment = pane?.assignment;
  const id = assignment?.opened;
  return id && assignment.display?.collections?.[id] === 'view' ? id : undefined;
}

/**
 * All projections of one explicit open share a review. Remember only a choice to
 * edit its copy or leave it. Each pane keeps its own visibility, scope and view.
 * A fresh open, even of the same object, gets an independent key. Once no layout
 * or history entry has that key, there is nothing for the grid to retain.
 */
export default class PaneReviews {
  private choices = new WeakMap<PaneReview, Edit | Outcome>();

  /**
   * @param originalOf - the stored collection that a working copy takes the
   *   place of where a pane opened a display set, if any
   */
  constructor(
    private shares: ReadonlyMap<string, CollectionShare>,
    private originalOf: (
      copy: CollectionShare | undefined,
      displaySetId: string
    ) => string | undefined
  ) {}

  reset() {
    this.choices = new WeakMap();
  }

  /**
   * Whether a pane is view-only by itself. A review makes its pane view-only as
   * well, but only for as long as it is open. The review knows what the pane that
   * opened it was; a projection can be in a pane that its layout makes view-only.
   */
  isLocked(pane: GridViewport | undefined): boolean {
    if (pane?.assignment?.display?.editing !== false) {
      return false;
    }
    return (
      !getReviewedFindings(pane) ||
      !!pane.reviewId?.locked ||
      pane.viewportOptions?.display?.editing === false
    );
  }

  /**
   * Whether an open takes the place of the review that a pane is in. A pane
   * that only has findings added from the overlay menu is not in a review: they
   * are part of what it shows.
   */
  isReplaced(pane: GridViewport): boolean {
    if (!getReviewedFindings(pane)) {
      return false;
    }
    if (!pane.reviewId) {
      return pane.assignment.display.editing === false;
    }
    for (let review = pane.reviewId; review; review = review.over) {
      if (!review.added && !this.choices.has(review)) {
        return true;
      }
    }
    return false;
  }

  /**
   * A new review of a pane. One that takes the place of another closes to what
   * the pane showed before both.
   */
  start(
    pane: GridViewport,
    opened: Pick<PaneReview, 'request' | 'displaySetId' | 'sourceDisplaySetIds'>,
    added = false
  ): PaneReview {
    const current = pane.reviewId;
    const review = { ...opened, locked: this.isLocked(pane), added };
    if (added) {
      return { ...review, before: current?.before ?? new Map(), over: current };
    }
    const reviewed = this.isReplaced(pane);
    const before = new Map(reviewed ? current?.before : undefined);
    if (pane.assignment && !before.has(pane.viewportId)) {
      before.set(pane.viewportId, { pane, reviewed });
    }
    return { ...review, before };
  }

  finish(review: PaneReview | undefined, outcome: Outcome) {
    if (review) {
      this.choices.set(review, outcome);
    }
  }

  /** The findings under the ones that a pane opened last, while it still shows them. */
  below(assignment: PaneAssignment, review: PaneReview | undefined): PaneReview | undefined {
    let under = review?.over;
    while (under && !this.isShown(assignment, under)) {
      under = under.over;
    }
    return under;
  }

  private isShown({ display }: PaneAssignment, review: PaneReview): boolean {
    const choice = this.choices.get(review);
    if (typeof choice === 'object' && this.shares.has(choice.collectionId)) {
      return display?.collections?.[choice.collectionId] === 'edit';
    }
    return typeof choice !== 'string' && display?.collections?.[review.displaySetId] === 'view';
  }

  /** The review of these findings in a pane, also when others were added over it. */
  find(pane: GridViewport, displaySetId: string): PaneReview | undefined {
    let review = pane.reviewId;
    while (review && review.displaySetId !== displaySetId) {
      review = review.over;
    }
    return review;
  }

  /** What a saved pane returns to, when its review was closed in another layout. */
  returnsTo(pane: GridViewport): PaneBeforeReview | undefined {
    const { reviewId: review, assignment } = pane;
    if (
      review &&
      this.choices.get(review) === 'closed' &&
      getReviewedFindings(pane) &&
      !this.below(assignment, review)
    ) {
      return review.before.get(pane.viewportId);
    }
  }

  /** A visibility change in one projection does not end the edit in the others. */
  hide(pane: GridViewport, panes: Iterable<GridViewport>, collectionId: string) {
    const choice = this.choices.get(pane.reviewId);
    if (typeof choice !== 'object' || choice.collectionId !== collectionId) {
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
    if (
      this.originalOf(this.shares.get(collectionId), assignment.opened) &&
      collections?.[collectionId] === 'edit'
    ) {
      this.choices.set(review, {
        collectionId,
        drawTo: drawTo === collectionId ? collectionId : undefined,
        activeSegmentationId: activeSegmentationId === collectionId ? collectionId : undefined,
      });
      // Loaded findings belong to the pane. There is nothing to close.
      review.before.clear();
    }
  }

  /**
   * Apply to a pane of an older layout, including one reached through another
   * study. Loaded findings show in a view-only pane too, without the edit.
   */
  restore(pane: GridViewport): PaneAssignment {
    const { assignment, reviewId: review } = pane;
    const choice = this.choices.get(review);
    if (!choice || !assignment.opened) {
      return assignment;
    }
    if (typeof choice === 'string' || this.isLocked(pane)) {
      const below = this.below(assignment, review);
      return below ? this.endOver(assignment, below) : this.end(assignment, pane);
    }
    if (assignment.display?.editing !== false) {
      return assignment;
    }
    return this.withEdit(assignment, choice);
  }

  /**
   * Leaves the images of the review of a pane, with the findings that the grid
   * shares. The pane can be edited again, unless it is view-only by itself.
   */
  end(assignment: PaneAssignment, pane: GridViewport): PaneAssignment {
    const display = { ...assignment.display };
    if (display.editing === false && !this.isLocked(pane)) {
      delete display.editing;
    }
    if (display.collections) {
      const collections = { ...display.collections };
      const ids = [assignment.opened];
      for (let each = pane.reviewId; each; each = each.over) {
        ids.push(each.displaySetId);
      }
      for (const id of ids) {
        if (collections[id] === 'view') {
          delete collections[id];
        }
      }
      display.collections = collections;
    }
    return { ...assignment, opened: undefined, display };
  }

  /** Takes the findings that a pane opened last off the ones below them. */
  endOver(assignment: PaneAssignment, below: PaneReview): PaneAssignment {
    const { [assignment.opened]: _ended, ...collections } = assignment.display?.collections ?? {};
    return {
      ...assignment,
      opened: below.displaySetId,
      display: { ...assignment.display, collections },
    };
  }

  /** Whether a working copy takes the place of a stored collection that a display set opens. */
  private replaces(copy: CollectionShare, displaySetId: string, collectionId: string): boolean {
    return copy.replaces === collectionId || this.originalOf(copy, displaySetId) === collectionId;
  }

  /**
   * Whether a pane itself shows a working copy of a stored collection, and not
   * just through its share.
   */
  hasCopyOf(pane: GridViewport | undefined, displaySetId: string, collectionId: string): boolean {
    const collections = pane?.assignment?.display?.collections ?? {};
    return Array.from(this.shares.values()).some(
      share =>
        (collections[share.collectionId] ?? 'hide') !== 'hide' &&
        !pane.sharedCollectionIds?.includes(share.collectionId) &&
        this.replaces(share, displaySetId, collectionId)
    );
  }

  /** A review of a stored collection must not inherit the editable replacement. */
  openCollection(
    assignment: PaneAssignment,
    displaySetId: string,
    collectionId: string,
    access: CollectionShare['access'],
    editing: boolean | undefined
  ): PaneAssignment {
    const collections = { ...assignment.display?.collections, [collectionId]: access };
    const display = { ...assignment.display, collections, editing };
    if (editing === false) {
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
        if (this.replaces(share, displaySetId, collectionId)) {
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
    from: GridViewport,
    to: PaneAssignment,
    collectionId: string | undefined,
    isEligible: (findings: Pick<CollectionShare, 'displaySetId' | 'sourceDisplaySetIds'>) => boolean
  ): PaneAssignment | undefined {
    const { display, opened } = from.assignment;
    if (!opened || !display) {
      return;
    }
    const readOnly = display.editing === false;
    const id = readOnly ? opened : display.drawTo;
    if (!id || (collectionId && collectionId !== id) || to.display?.collections?.[id] === 'hide') {
      return;
    }
    const share = this.shares.get(id);
    // Findings of one pane have no share. Their review knows what they reference.
    const findings = share ?? (readOnly ? this.find(from, id) : undefined);
    if (
      !findings ||
      (findings.displaySetId !== opened && !this.originalOf(share, opened)) ||
      !findings.sourceDisplaySetIds.includes(to.source) ||
      !isEligible(findings)
    ) {
      return;
    }
    if (readOnly) {
      if (!share?.replaces && display.collections?.[id] === 'view') {
        return this.openCollection(to, opened, id, 'view', false);
      }
      return;
    }
    if (
      share?.replaces &&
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
    const original = this.originalOf(this.shares.get(collectionId), assignment.opened);
    const { display } = assignment;
    if (!original || display?.collections?.[collectionId] === 'hide') {
      return assignment;
    }
    const next: PaneDisplay = {
      ...display,
      collections: { ...display?.collections, [original]: 'hide', [collectionId]: 'edit' },
      editing: true,
      ...(drawTo && { drawTo }),
      ...(activeSegmentationId && { activeSegmentationId }),
    };
    return { ...assignment, display: next };
  }
}
