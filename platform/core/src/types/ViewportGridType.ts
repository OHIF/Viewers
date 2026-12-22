import type {
  Enums,
  Types as CornerstoneTypes,
  PlanarDisplaySetAppearance,
  Volume3DDisplaySetAppearance,
} from '@cornerstonejs/core';

type PaneOrientation = `${Enums.OrientationAxis}` | CornerstoneTypes.OrientationVectors;

type LayerAppearance = Partial<PlanarDisplaySetAppearance> | Partial<Volume3DDisplaySetAppearance>;

/** Synchronization membership belongs to the layout. A string uses the same id and type. */
export type SyncGroup = {
  type: string;
  id?: string;
  /** Keep membership when the source changes but never share VOI between unlike modalities. */
  groupBy?: 'modality';
  source?: boolean;
  target?: boolean;
  options?: Record<string, unknown>;
};

export interface GridViewportOptions {
  id?: string;
  viewportId?: string;
  /** Viewport family, e.g. planar (acquired or reconstructed), volume3d, video, wholeslide or ecg. */
  viewportType?: string;
  toolGroupId?: string;
  presentationIds?: AppTypes.PresentationIds;
  flipHorizontal?: boolean;
  //
  orientation?: PaneOrientation;
  allowUnmatchedView?: boolean;
  background?: [number, number, number];
  syncGroups?: Array<SyncGroup | string>;
  /** Initial display settings. A layout's `editing: false` applies across changes of series. */
  display?: PaneDisplay;
  rotation?: number;
  initialImageOptions?: unknown;
  customViewportProps?: Record<string, unknown>;
  //
  displayArea?: unknown;
  viewReference?: CornerstoneTypes.ViewReference;
}

/**
 * The access that a viewport gives a collection.
 *
 * - `view`: shown, and navigable, but not editable in this pane.
 * - `edit`: shown and editable in this pane, subject to the pane's `editing`
 *   and the locks of the data.
 * - `hide`: an explicit choice of the user or the application to leave the
 *   collection out of this pane. It is OHIF intent and never reaches
 *   Cornerstone: the pane passes the collections without it (see
 *   `ViewportGridService.getCornerstoneDisplay`). It keeps a shared collection
 *   from coming back into the pane.
 */
export type CollectionAccess = 'view' | 'edit' | 'hide';

/**
 * Native scope rules are serializable pane intent. Registered predicates can
 * supply additional keys without loading the tools package in platform/core.
 */
type PaneSourceRules = {
  displaySet?: 'same';
  dimensionGroup?: 'same';
  ohifEligible?: true | 'shared';
  [key: string]: unknown;
};

type PaneFinding =
  | { annotationUID: string; segmentationId?: never; segmentIndex?: never }
  | { segmentationId: string; segmentIndex?: never; annotationUID?: never }
  | { segmentationId: string; segmentIndex: number; annotationUID?: never };

export type PaneScope = {
  default?: PaneSourceRules;
  annotation?: PaneSourceRules;
  segmentation?: PaneSourceRules;
  where?: Record<string, unknown> | null;
  exclude?: readonly PaneFinding[];
};

/** A scalar layer drawn over the source of a pane, such as a parametric map or a PET of a fusion. */
export interface PaneLayer {
  /** The display set instance UID of the layer. */
  displaySetId: string;
  /**
   * The Cornerstone appearance of the layer at its mount, in Cornerstone's
   * keys (`colormap`, `opacity`, `voiRange`, ...). Unset, the host chooses the
   * look of the layer from its modality.
   */
  appearance?: LayerAppearance;
}

/** What the pane looks at when it mounts its source. */
export interface PaneView {
  /** A Cornerstone orientation; unset, a planar pane shows the acquired images. */
  orientation?: PaneOrientation;
  /** The index of the image of the source to start on. */
  initialImageIdIndex?: number;
  /** A Cornerstone view reference to start on. */
  initialViewReference?: CornerstoneTypes.ViewReference;
  [key: string]: unknown;
}

/**
 * The display settings of the pane, in the vocabulary of Cornerstone's
 * `context.forViewport(viewport).configure(...)` and `view.scope.configure(...)`.
 */
export interface PaneDisplay {
  /**
   * The collections of findings in the pane, by collection id, and the
   * access of each. A pane without a map keeps Cornerstone's default
   * (`{ default: 'edit' }`). Cornerstone replaces it with a map, so the grid
   * adds `default: 'edit'` to a map that does not name `default`;
   * `default: 'hide'` leaves the default collection out of the pane.
   */
  collections?: Record<string, CollectionAccess>;
  /** `false` makes the whole pane view-only. */
  editing?: boolean;
  /** The collection that a new drawing goes to. */
  drawTo?: string;
  /** The segmentation that the brush paints in this pane. */
  activeSegmentationId?: string;
  /** The scope of the pane, as `view.scope.configure` takes it. */
  scope?: PaneScope;
}

/**
 * What one pane of the grid shows. The grid keeps it as the durable intent of
 * the pane: it survives a layout change, a one-up toggle and a pane that is
 * made again, and the grid applies the current sharing to it each time. It
 * holds no Cornerstone runtime state.
 *
 * The host of the pane gets it as its `assignment` prop, along with
 * `displaySets` (the source, then the scalar layers that are loaded) and the
 * `viewportOptions` of the pane.
 */
export interface PaneAssignment {
  viewportId: string;
  /**
   * The SEG, RTSTRUCT or measurement SR that was opened in this viewport, on the
   * images that it references, and that is neither loaded nor closed yet. It is
   * read-only until it is loaded. Nothing else sets it: not a series, and not a
   * parametric map, which is one of the `layers`.
   */
  opened?: string;
  /** The display set instance UID that the pane draws. */
  source: string;
  /**
   * The scalar layers over the source, in draw order. An entry whose
   * `displaySetId` is the source sets the appearance of the source and adds
   * no layer.
   */
  layers?: PaneLayer[];
  view?: PaneView;
  display?: PaneDisplay;
}

/**
 * The state of an `open` of a pane that has not finished, or that failed.
 *
 * - `resolving`: the grid is finding the display set that the opened display
 *   set is shown on.
 * - `loading`: the opened display set loads; `progress` is a fraction when
 *   the loader reports one.
 * - `ambiguous`: the opened display set references more than one display set
 *   and the grid does not choose one: `candidates` lists them, and
 *   `open(viewportId, opened, { source })` chooses.
 * - `failed`: the open failed; `retry(viewportId)` runs it again.
 */
export type PaneLoadStatus = 'resolving' | 'loading' | 'ambiguous' | 'failed';

export interface PaneLoadState {
  viewportId: string;
  /** The display set that the pane opens. */
  displaySetId: string;
  status: PaneLoadStatus;
  progress?: number;
  /** The display sets to choose from when `status` is `ambiguous`. */
  candidates?: string[];
  error?: { message: string; code?: string };
}

/** The options of `ViewportGridService.open`. */
export interface OpenOptions {
  /** The display set to show the opened display set on. Skips the resolution. */
  source?: string;
  /**
   * The layers to draw over the images, in draw order: a PET over a CT. They
   * replace the layers of the viewport. An entry for the images themselves sets
   * their appearance.
   */
  layers?: PaneLayer[];
  /** The access of an opened SEG, RTSTRUCT or SR. Defaults to `view`, read-only. */
  access?: Exclude<CollectionAccess, 'hide'>;
  /**
   * Where an opened SEG, RTSTRUCT or SR shows. `viewport` (the default) keeps it
   * in the viewport that opened it; `compatible` shows it in every viewport, now
   * and later, whose images it fits.
   */
  share?: 'viewport' | 'compatible';
  /**
   * Adds an opened SEG, RTSTRUCT or SR to what the viewport shows, as the overlay
   * menu does. By default it takes the place of the one that is open there.
   */
  add?: boolean;
  /**
   * The `editing` of the viewport for an opened SEG, RTSTRUCT or SR. Defaults to
   * `false`, and with `add` to what the viewport has.
   */
  editing?: boolean;
  /** The collection of the measurement that `view` jumps to. */
  collectionId?: string;
  /** The appearance of an opened layer. */
  appearance?: LayerAppearance;
  /** Overrides the view of the viewport. */
  view?: PaneView;
}

/** What `ViewportGridService.update` changes. A field that is left out stays as it is. */
export interface UpdateOptions {
  /** Merges by key. A key set to `undefined` is cleared. */
  view?: PaneView;
  /** Merges by key. A key set to `undefined` is cleared. `collections` is one key. */
  display?: PaneDisplay;
  /** All the layers, in draw order. */
  layers?: PaneLayer[];
  /** All the synchronization groups. */
  syncGroups?: GridViewportOptions['syncGroups'];
}

/** The result of `ViewportGridService.open`. */
export type OpenResult =
  | { status: 'opened'; viewports: PaneAssignment[] }
  | { status: 'ambiguous'; candidates: string[] }
  /** `reason` is a sentence for the user, who has been told. */
  | { status: 'rejected'; reason: string; code: string }
  | { status: 'failed'; error: Error }
  | { status: 'aborted' };

/**
 * A collection that the grid shows in every pane whose source it is eligible
 * for: the panes of the grid now, and the panes made later. Internal.
 */
export interface CollectionShare {
  collectionId: string;
  /** The display set that holds the findings of the collection. */
  displaySetId: string;
  /** The display sets that the findings reference. */
  sourceDisplaySetIds: string[];
  access: Exclude<CollectionAccess, 'hide'>;
}

/** Where the edits of a pane go: new drawings, and the brush. Internal. */
export type EditTarget = Pick<PaneDisplay, 'drawTo' | 'activeSegmentationId'>;

/** A pane before a review. Internal. */
export interface PaneBeforeReview {
  pane: GridViewport;
  /** Where the reader was in the source, when the review shows the same one. */
  view?: PaneView;
  /** The pane was in a review already. Closing goes past that one. */
  reviewed?: boolean;
  /** Another pane, as the review left it. The reader has not changed it since while it is the same. */
  left?: GridViewport;
}

/**
 * One open of findings for a read-only review. The projections of its pane, in
 * other panes and in other layouts, share the object.
 */
export interface PaneReview {
  readonly request: number;
  /** The display set of the findings. */
  readonly displaySetId: string;
  /** The display sets that the findings reference. */
  readonly sourceDisplaySetIds: string[];
  /**
   * The pane was view-only by itself (`display.editing: false`) before the
   * review, and stays so when the review ends or its findings are loaded.
   */
  readonly locked: boolean;
  /** The findings were added to what the pane shows, from the overlay menu. */
  readonly added: boolean;
  /** What closing the review returns to, by viewport id. */
  readonly before: Map<string, PaneBeforeReview>;
  /** The review under this one, for findings that were added over it. */
  readonly over?: PaneReview;
}

export interface GridViewport {
  viewportId: string;
  /**
   * The display sets that the host mounts: the source of the assignment,
   * then its scalar layers that are loaded. Derived from `assignment`.
   */
  displaySetInstanceUIDs: string[];
  /** What the pane shows; unset for an empty pane. */
  assignment?: PaneAssignment;
  viewportOptions: GridViewportOptions;
  displaySetSelectors: unknown[];
  /** Per display set options, aligned with `displaySetInstanceUIDs`. */
  displaySetOptions: unknown[];
  x: number;
  y: number;
  width: number;
  height: number;
  viewportLabel: string | null;
  isReady: boolean;
  positionId?: string;
  /**
   * The collections of `assignment.display.collections` that the grid added
   * for its shares, rather than the caller of the pane. Internal: the grid
   * takes them back when the shares change.
   */
  sharedCollectionIds?: string[];
  /** One explicit collection open, retained across projections of that pane. */
  reviewId?: PaneReview;
  /** The options of the layers that are not mounted yet. Internal. */
  pendingDisplaySetOptions?: Record<string, unknown>;
  /** Layout intent until a derived object resolves to a source or is dismissed. */
  pendingDisplaySetIds?: string[];
}

export interface Layout {
  numRows: number;
  numCols: number;
  layoutType: string;
}

export type GridViewports = Map<string, GridViewport>;

// Hidden cells are navigation state, never additional panes to render or load.
export type ViewportGridSnapshot = ViewportGridState & {
  hiddenByPosition?: ReadonlyMap<string, GridViewport>;
};

export interface ViewportGridState {
  activeViewportId: string | null;
  layout: Layout;
  isHangingProtocolLayout: boolean;
  viewports: GridViewports;
}
