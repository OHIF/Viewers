import type {
  CollectionShare,
  EditTarget,
  GridViewport,
  PaneAssignment,
  PaneBeforeReview,
  PaneDisplay,
  PaneReview,
} from '../../types/ViewportGridType';

/**
 * What became of an open:
 * - `closed`: the pane returned to what it showed before.
 * - `ended`: the images stayed, without what was opened on them.
 * - an edit target: it was loaded, and the panes that had it open edit it.
 */
type Outcome = 'closed' | 'ended' | EditTarget;

type PaneState = Pick<GridViewport, 'assignment' | 'reviewId' | 'viewportOptions'>;

/** Whether a pane itself shows a collection. */
export function showsCollection(assignment: PaneAssignment | undefined, id: string): boolean {
  return (assignment?.display?.collections?.[id] ?? 'hide') !== 'hide';
}

/** Drops the entries of findings that are no longer open in a pane, but not a choice to leave them out. */
function withoutEntries(display: PaneDisplay | undefined, ids: string[]): PaneDisplay {
  const next = { ...display };
  const entries = Object.entries(next.collections ?? {}).filter(
    ([id, access]) => access === 'hide' || !ids.includes(id)
  );
  if (entries.length) {
    next.collections = Object.fromEntries(entries);
  } else {
    delete next.collections;
  }
  return next;
}

/**
 * What the panes have open: a SEG, an RTSTRUCT or a measurement SR that is not
 * loaded yet. All projections of one explicit open share a review. Remember only
 * what became of it. Each pane keeps its own visibility, scope and view.
 * A fresh open, even of the same object, gets an independent key. Once no layout
 * or history entry has that key, there is nothing for the grid to retain.
 */
export default class PaneReviews {
  private outcomes = new WeakMap<PaneReview, Outcome>();

  /** @param isLoaded - whether an object is loaded into the viewer. It is not open anywhere then. */
  constructor(private isLoaded: (displaySetId: string) => boolean) {}

  reset() {
    this.outcomes = new WeakMap();
  }

  /**
   * Whether a pane is view-only by itself. A review makes its pane view-only as
   * well, but only for as long as it is open. The review knows what the pane that
   * opened it was; a projection can be in a pane that its layout makes view-only.
   */
  isLocked(pane: PaneState | undefined): boolean {
    if (pane?.assignment?.display?.editing !== false) {
      return false;
    }
    return (
      !pane.assignment.opened ||
      !!pane.reviewId?.locked ||
      pane.viewportOptions?.display?.editing === false
    );
  }

  private isOpen(review: PaneReview): boolean {
    return !this.outcomes.has(review) && !this.isLoaded(review.displaySetId);
  }

  /**
   * Whether an open takes the place of the review that a pane is in. A pane
   * that only has findings added from the overlay menu is not in a review: they
   * are part of what it shows.
   */
  isReplaced(pane: GridViewport): boolean {
    if (!pane.assignment?.opened) {
      return false;
    }
    if (!pane.reviewId) {
      return pane.assignment.display?.editing === false;
    }
    for (let review = pane.reviewId; review; review = review.over) {
      if (!review.added && this.isOpen(review)) {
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
      this.outcomes.set(review, outcome);
    }
  }

  /** The findings under the ones that a pane opened last, while it still shows them. */
  below(assignment: PaneAssignment, review: PaneReview | undefined): PaneReview | undefined {
    let under = review?.over;
    while (under && !(this.isOpen(under) && showsCollection(assignment, under.displaySetId))) {
      under = under.over;
    }
    return under;
  }

  /** The review of these findings in a pane, also when others were added over it. */
  find(pane: GridViewport, displaySetId: string): PaneReview | undefined {
    let review = pane.reviewId;
    while (review && review.displaySetId !== displaySetId) {
      review = review.over;
    }
    return review;
  }

  /**
   * Whether a pane stays on its images when its review closes: findings under it
   * were loaded since, and show there.
   */
  keepsImages({ assignment, reviewId }: PaneState): boolean {
    for (let under = reviewId?.over; under; under = under.over) {
      if (this.isLoaded(under.displaySetId) && showsCollection(assignment, under.displaySetId)) {
        return true;
      }
    }
    return false;
  }

  /** What a saved pane returns to, when its review was closed in another layout. */
  returnsTo(pane: GridViewport): PaneBeforeReview | undefined {
    const { reviewId: review, assignment } = pane;
    if (
      review &&
      this.outcomes.get(review) === 'closed' &&
      assignment?.opened &&
      !this.below(assignment, review) &&
      !this.keepsImages(pane)
    ) {
      return review.before.get(pane.viewportId);
    }
  }

  /**
   * What a pane shows once its findings are no longer open: they were loaded,
   * closed or removed, in this pane or, for a pane of an older layout, anywhere
   * else since. It goes on with the ones under them. Every pane that the grid
   * makes passes through here, so `opened` always names something that is open.
   */
  settle(pane: PaneState): { assignment: PaneAssignment; review?: PaneReview } {
    const { assignment, reviewId: review } = pane;
    const { opened } = assignment;
    if (!opened) {
      return { assignment };
    }
    const outcome = this.outcomes.get(review);
    if (!outcome && !this.isLoaded(opened) && showsCollection(assignment, opened)) {
      return { assignment, review };
    }
    const below = this.below(assignment, review);
    const settled = below ? this.endOver(assignment, below) : this.end(assignment, pane);
    if (typeof outcome === 'object' && this.isLoaded(opened) && !this.isLocked(pane)) {
      settled.display = { ...settled.display, ...outcome, editing: true };
    }
    return { assignment: settled, review: below };
  }

  /**
   * Leaves the images of the review of a pane, with the findings that the grid
   * shares. The pane can be edited again, unless it is view-only by itself.
   */
  end(assignment: PaneAssignment, pane: PaneState): PaneAssignment {
    const ids = [assignment.opened];
    for (let each = pane.reviewId; each; each = each.over) {
      ids.push(each.displaySetId);
    }
    const display = withoutEntries(assignment.display, ids);
    if (display.editing === false && !this.isLocked(pane)) {
      delete display.editing;
    }
    return { ...assignment, opened: undefined, display };
  }

  /** Takes the findings that a pane opened last off the ones below them. */
  endOver(assignment: PaneAssignment, below: PaneReview): PaneAssignment {
    return {
      ...assignment,
      opened: below.displaySetId,
      display: withoutEntries(assignment.display, [assignment.opened]),
    };
  }

  /** A pane opens findings. While they are open read-only, it edits nothing else either. */
  open(
    assignment: PaneAssignment,
    displaySetId: string,
    access: CollectionShare['access'],
    editing: boolean | undefined
  ): PaneAssignment {
    const collections = { ...assignment.display?.collections, [displaySetId]: access };
    const display = { ...assignment.display, collections, editing };
    if (editing === false) {
      delete display.activeSegmentationId;
      delete display.drawTo;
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

  /**
   * Moves the findings of a pane with it to another series that they reference:
   * the ones that it has open, or the loaded report that it draws to.
   */
  followFinding(
    from: GridViewport,
    to: PaneAssignment,
    collectionId: string | undefined,
    loaded: CollectionShare | undefined,
    isEligible: (findings: Pick<CollectionShare, 'displaySetId' | 'sourceDisplaySetIds'>) => boolean
  ): PaneAssignment | undefined {
    const { opened, display } = from.assignment;
    const readOnly = !!opened && display?.editing === false;
    const id = readOnly ? opened : display?.drawTo;
    if (!id || (collectionId && collectionId !== id) || to.display?.collections?.[id] === 'hide') {
      return;
    }
    // Findings that are open in one pane have no share. Their review knows what they reference.
    const findings = loaded?.displaySetId === id ? loaded : readOnly && this.find(from, id);
    if (
      !findings ||
      !findings.sourceDisplaySetIds.includes(to.source) ||
      !isEligible(findings) ||
      !showsCollection(from.assignment, id)
    ) {
      return;
    }
    if (readOnly) {
      return this.open(to, id, display.collections[id] as CollectionShare['access'], false);
    }
    if (loaded && display.editing) {
      return { ...to, display: { ...to.display, drawTo: id, editing: true } };
    }
  }
}
