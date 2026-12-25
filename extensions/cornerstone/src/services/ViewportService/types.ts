import type { Types as csTypes } from '@cornerstonejs/core';
import type { Types as OhifTypes } from '@ohif/core';

/**
 * The Cornerstone 6 viewport families OHIF mounts. One planar family shows
 * acquired images, reformats, fusion and projections: OHIF never chooses a
 * stack or a volume, Cornerstone does from the mount and the orientation.
 */
export type ViewportFamily = 'planar' | 'volume3d' | 'video' | 'wholeSlide' | 'ecg';

// Use the grid's content directly. Only the live engine and the request
// lifecycle belong to the Cornerstone extension.
export type CollectionPolicy = AppTypes.ViewportGrid.CollectionAccess;
export type ViewportDisplayPolicy = AppTypes.ViewportGrid.ViewportDisplay;
export type ViewportLayer = AppTypes.ViewportGrid.ViewportLayer;
export type ViewportView = AppTypes.ViewportGrid.ViewportView;
export type ViewportContent = AppTypes.ViewportGrid.ViewportContent;
export type ViewportOrientation =
  | string
  | { viewPlaneNormal: csTypes.Point3; viewUp?: csTypes.Point3 };

/** What the host passes to `mount`. */
export type ViewportMountInput = {
  /** The grid owns source selection, layers and finding collections. */
  content: ViewportContent;
  /** The source and scalar layer display sets of the pane. */
  displaySets?: OhifTypes.DisplaySet[];
  viewportOptions?: AppTypes.ViewportGrid.GridViewportOptions;
  /** Protocol appearance options aligned with displaySets. */
  displaySetOptions?: Array<Record<string, unknown>>;
};

/**
 * Where a pane is in its lifecycle. `requested`: a mount was asked for and has
 * not committed. `committed`: the Cornerstone viewport shows the requested
 * display sets. `rendered`: it drew them at least once. `failed`: the mount
 * rejected and the previous content stays. `cancelled`: the mount stopped
 * without a newer request of this service, for example a direct
 * `setDisplaySets` call of another caller.
 */
export type ViewportStatus =
  | 'empty'
  | 'requested'
  | 'committed'
  | 'rendered'
  | 'failed'
  | 'cancelled';

export type ViewportCommittedContent = Readonly<{
  /** The request that mounted it, undefined when another caller changed the viewport. */
  requestId?: number;
  displaySetIds: readonly string[];
  sourceDisplaySetId?: string;
}>;

export type ViewportRenderState = Readonly<{
  viewportId: string;
  status: ViewportStatus;
  /** The request the status describes. */
  requestId: number;
  family?: ViewportFamily;
  /** The newest content asked for. */
  requested?: ViewportContent;
  /** What the Cornerstone viewport shows, from its last DISPLAY_SETS_CHANGED. */
  committed?: ViewportCommittedContent;
  /**
   * The images that the volumes of the pane lack since their load ended: a mount commits before
   * its images are in, so a pane without any of them is `rendered`. `retryImages` loads them.
   */
  missingImages?: 'some' | 'all';
  error?: unknown;
}>;

export type ViewportRequestStatus =
  | 'committed'
  | 'unchanged'
  | 'superseded'
  | 'cancelled'
  | 'failed'
  | 'detached';

/** What `mount` resolves with. It never rejects. */
export type ViewportRequestResult = Readonly<{
  viewportId: string;
  requestId: number;
  status: ViewportRequestStatus;
  error?: unknown;
}>;

export type RenderStateChangedEvent = Readonly<{
  viewportId: string;
  requestId: number;
  status: ViewportStatus;
  previousStatus: ViewportStatus;
  state: ViewportRenderState;
}>;

export type ViewportDataChangedEvent = Readonly<{
  viewportId: string;
  /** The request that committed, undefined for a change another caller made. */
  requestId?: number;
  viewport: csTypes.IViewport;
  displaySetIds: readonly string[];
  sourceDisplaySetId?: string;
  /** The OHIF display sets of `displaySetIds` that the catalog knows. */
  displaySets: OhifTypes.DisplaySet[];
}>;
