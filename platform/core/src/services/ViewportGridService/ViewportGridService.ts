import isEqual from 'lodash.isequal';
import { canReferenceDisplaySet } from '../DisplaySetService/displaySetReferences';

import { PubSubService } from '../_shared/pubSubServiceInterface';
import uuidv4 from '../../utils/uuidv4';
import type {
  CollectionAccess,
  CollectionShare,
  GridViewport,
  GridViewportOptions,
  GridViewports,
  OpenOptions,
  OpenResult,
  PaneAssignment,
  PaneBeforeReview,
  PaneDisplay,
  PaneLoadState,
  PaneReview,
  PaneView,
  ViewportGridState,
  ViewportGridSnapshot,
} from '../../types/ViewportGridType';
import {
  DEFAULT_OPEN_ROLES,
  assignmentFromDisplaySetIds,
  explicitDisplayOf,
  getAssignmentDisplaySetIds,
  getCornerstoneDisplay,
  mergeOptions,
  normalizeAssignment,
  viewFromViewportOptions,
  withSharedCollections,
  withoutPaneContent,
} from './paneAssignments';
import PaneReviews, { getReviewedFindings } from './PaneReviews';
import PaneLoads, { type LoadOutcome } from './PaneLoads';
import type { PaneRole } from './paneAssignments';

type PresentationIdProvider = (
  id: string,
  { viewport, viewports, isUpdatingSameViewport }
) => unknown;

/** Where the reader is in a display set that a pane shows; undefined when the pane does not show it. */
type ViewReader = (viewportId: string, displaySetId: string) => PaneView | undefined;

type LayoutOptions = {
  numCols: number;
  numRows: number;
  layoutOptions?: Array<{
    x: number;
    y: number;
    width: number;
    height: number;
    positionId?: string;
  }>;
  layoutType?: string;
  activeViewportId?: string;
  findOrCreateViewport?: (
    position: number,
    positionId: string
  ) => Partial<GridViewport> | undefined;
  isHangingProtocolLayout?: boolean;
  /** Previous panes for the matched protocol cells, scoped to one study. */
  origins?: ReadonlyMap<string, { pane: GridViewport; keepAddedLayers: boolean }>;
  onReady?: () => void;
};

type LayoutTransition =
  | { kind: 'replace'; hidden?: ReadonlyMap<string, GridViewport> }
  | { kind: 'oneUp'; layout: ViewportGridState }
  | { kind: 'restoreOneUp' }
  | { kind: 'resize'; hidden: Map<string, GridViewport> };

/** A viewport match supplied by a hanging protocol. */
type ViewportUpdate = {
  viewportId: string;
  displaySetInstanceUIDs?: string[];
  viewportOptions?: GridViewportOptions;
  displaySetOptions?: unknown[];
};

/** What a commit makes one pane show. */
type PaneInput = {
  viewportId: string;
  /** Undefined for an empty pane. */
  assignment?: PaneAssignment;
  viewportOptions: GridViewportOptions;
  /** Protocol display options, by display set. */
  optionsById: Map<string, unknown>;
  /**
   * The pane whose display the assignment carries, when it is not the pane
   * that the commit replaces (a pane of a stored layout).
   */
  displayOrigin?: GridViewport;
  reviewId?: GridViewport['reviewId'];
  /** The pane comes back as it was, with the presentation that it kept. */
  returns?: boolean;
};

/** The phase of an `open` of a pane that the loads do not say. */
type PanePhase = Omit<PaneLoadState, 'viewportId'>;

/** A layout can name several findings before their image source is known. */
type RequestOptions = OpenOptions & {
  layout?: { displaySetIds: string[]; optionsById: PaneInput['optionsById'] };
};

type PaneRequest = {
  id: number;
  displaySetId: string;
  options: RequestOptions;
  retry: () => Promise<OpenResult>;
  /** Settles when the request ends: done, or replaced by another change of the pane. */
  ended: Promise<void>;
  end: () => void;
};

type EligibilityContext = {
  displaySet: AppTypes.DisplaySet;
  sourceDisplaySet: AppTypes.DisplaySet;
  references: string[];
  servicesManager: AppTypes.ServicesManager;
  isEligibleByMetadata: () => boolean;
};

/** A shared collection, with what only the grid needs to know of it. */
type GridShare = CollectionShare & {
  /** An open made the share, not a caller of `shareCollection`. */
  fromOpen?: boolean;
  /** Whether a working copy takes the place of these stored findings as well. */
  isCopyOf?: (displaySet: AppTypes.DisplaySet) => boolean;
};

class OpenRejection extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
  }
}

/** The modality of a display set that has no handler name. */
const MODALITY_ROLES: Readonly<Record<string, PaneRole>> = Object.freeze({
  SEG: 'collection',
  RTSTRUCT: 'collection',
  PMAP: 'layer',
});

function createDefaultState(): ViewportGridState {
  return {
    activeViewportId: null,
    layout: {
      numRows: 0,
      numCols: 0,
      layoutType: 'grid',
    },
    // Whether the layout is the layout of a hanging protocol, so that a pane
    // keeps the options of the protocol when its display set changes. A custom
    // grid layout turns it off, so that a series that does not reconstruct can
    // be dropped into a pane of an MPR protocol.
    isHangingProtocolLayout: false,
    viewports: new Map([
      [
        'default',
        {
          viewportId: 'default',
          displaySetInstanceUIDs: [],
          isReady: false,
          viewportOptions: {
            viewportId: 'default',
          },
          displaySetSelectors: [],
          displaySetOptions: [{}],
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          viewportLabel: null,
        },
      ],
    ]),
  };
}

/**
 * Returns the viewport of the new layout that is to be active: the pane with
 * the orientation and the display sets of the active pane before.
 */
function determineActiveViewportId(state: ViewportGridState, newViewports: GridViewports) {
  const { activeViewportId } = state;
  const currentActiveViewport = state.viewports.get(activeViewportId);

  if (!currentActiveViewport) {
    const firstViewport = newViewports.values().next().value;
    return firstViewport?.viewportOptions?.viewportId ?? null;
  }

  const currentActiveDisplaySetInstanceUIDs = currentActiveViewport.displaySetInstanceUIDs || [];
  const currentOrientation = currentActiveViewport.viewportOptions?.orientation;

  const sortedViewports = Array.from(newViewports.values())
    .filter(viewport => viewport.displaySetInstanceUIDs?.length > 0)
    .sort((a, b) => {
      const aOrientationMatch = a.viewportOptions.orientation === currentOrientation;
      const bOrientationMatch = b.viewportOptions.orientation === currentOrientation;
      if (aOrientationMatch !== bOrientationMatch) {
        return Number(bOrientationMatch) - Number(aOrientationMatch);
      }
      const aMatch = a.displaySetInstanceUIDs.some(uid =>
        currentActiveDisplaySetInstanceUIDs.includes(uid)
      );
      const bMatch = b.displaySetInstanceUIDs.some(uid =>
        currentActiveDisplaySetInstanceUIDs.includes(uid)
      );
      return Number(bMatch) - Number(aMatch);
    });

  return sortedViewports[0]?.viewportId ?? newViewports.keys().next().value ?? null;
}

function unique(ids: string[]): string[] {
  return Array.from(new Set(ids.filter(Boolean)));
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Synchronization and a layout's edit restriction stay with the pane when
 * its images change. A review's temporary restriction belongs to its assignment. */
function withPaneSettings(
  options: GridViewportOptions,
  current?: GridViewportOptions
): GridViewportOptions {
  const { syncGroups: _earlier, ...next } = options;
  if (current?.display?.editing === false) {
    next.display = { ...next.display, editing: false };
  }
  return current?.syncGroups ? { ...next, syncGroups: current.syncGroups } : next;
}

/** What a pane shows by itself, without its view and without what the grid shares into it. */
function contentOf({ assignment, sharedCollectionIds }: GridViewport) {
  const { source, opened, layers, display } = assignment ?? ({} as Partial<PaneAssignment>);
  return {
    source,
    opened,
    layers,
    display: explicitDisplayOf(display, display, sharedCollectionIds),
  };
}

function isSameContent(a: GridViewport, b: GridViewport): boolean {
  return isEqual(contentOf(a), contentOf(b));
}

/**
 * Whether a collection or a layer can be shown on a source, from the metadata
 * alone, with no viewport: the display sets that it references, or a frame of
 * reference that it shares with a source that reconstructs.
 */
export function isEligibleByMetadata({
  displaySet,
  sourceDisplaySet,
  references = [],
  sharedReportSources = [],
}: {
  displaySet?: AppTypes.DisplaySet;
  sourceDisplaySet?: AppTypes.DisplaySet;
  references?: string[];
  sharedReportSources?: AppTypes.DisplaySet[];
}): boolean {
  if (!displaySet || !sourceDisplaySet) {
    return false;
  }
  const sourceId = sourceDisplaySet.displaySetInstanceUID;
  if (
    displaySet.displaySetInstanceUID === sourceId ||
    displaySet.unsupported ||
    sourceDisplaySet.unsupported ||
    !canReferenceDisplaySet(displaySet, sourceDisplaySet) ||
    (displaySet.FrameOfReferenceUID &&
      sourceDisplaySet.FrameOfReferenceUID &&
      displaySet.FrameOfReferenceUID !== sourceDisplaySet.FrameOfReferenceUID)
  ) {
    return false;
  }
  if (references.includes(sourceId) || displaySet.referencedDisplaySetInstanceUID === sourceId) {
    return true;
  }
  // An SR can reference several series and have no frame of its own. Check
  // each image source independently. Cornerstone still checks each finding.
  if (displaySet.isImagingMeasurementReport) {
    return sharedReportSources.some(
      source =>
        source &&
        canReferenceDisplaySet(displaySet, source) &&
        isEligibleByMetadata({ displaySet: source, sourceDisplaySet })
    );
  }
  // Past the display sets that it references, a frame of reference says where
  // the data is only when both sides are volumes: two series can share a frame
  // and be unrelated, and the data of a stack belongs to its images.
  const frameOfReferenceUID = displaySet.FrameOfReferenceUID;
  return Boolean(
    frameOfReferenceUID &&
      frameOfReferenceUID === sourceDisplaySet.FrameOfReferenceUID &&
      displaySet.isReconstructable &&
      sourceDisplaySet.isReconstructable
  );
}

/**
 * The viewport grid: the layout, and what each pane shows.
 *
 * Every change of what a pane shows goes through one path - the layout of a
 * hanging protocol, a stage change, a drop, a one-up toggle, a stored layout,
 * `open` and `setAssignments` - which
 * gives each pane a {@link PaneAssignment}, applies the shared collections to
 * it, and mounts the layers that are loaded.
 *
 * The grid holds its state itself; the React provider subscribes to it.
 */
class ViewportGridService extends PubSubService {
  public static readonly EVENTS = {
    ACTIVE_VIEWPORT_ID_CHANGED: 'event::activeviewportidchanged',
    LAYOUT_CHANGED: 'event::layoutChanged',
    GRID_STATE_CHANGED: 'event::gridStateChanged',
    GRID_SIZE_CHANGED: 'event::gridSizeChanged',
    VIEWPORTS_READY: 'event::viewportsReady',
    VIEWPORT_ONDROP_HANDLED: 'event::viewportOnDropHandled',
    /** The load state of a pane changed: `{ viewportId, loadState }`, `loadState` undefined when done. */
    PANE_LOAD_STATE_CHANGED: 'event::paneLoadStateChanged',
  };

  public static REGISTRATION = {
    name: 'viewportGridService',
    altName: 'ViewportGridService',
    create: ({ servicesManager, extensionManager }) => {
      return new ViewportGridService({ servicesManager, extensionManager });
    },
  };

  /** The default state, a grid with one empty pane. */
  public static getDefaultState = createDefaultState;
  /** See {@link getCornerstoneDisplay}. */
  public static getCornerstoneDisplay = getCornerstoneDisplay;
  /** See {@link getAssignmentDisplaySetIds}. */
  public static getAssignmentDisplaySetIds = getAssignmentDisplaySetIds;
  public static isEligibleByMetadata = isEligibleByMetadata;

  servicesManager: AppTypes.ServicesManager;
  presentationIdProviders: Map<string, PresentationIdProvider>;
  private readView?: ViewReader;

  private extensionManager?: AppTypes.ExtensionManager;
  private state: ViewportGridState = createDefaultState();
  private stateListeners = new Set<() => void>();

  private shares = new Map<string, GridShare>();
  private readonly reviews = new PaneReviews(this.shares, (copy, displaySetId) =>
    this._originalOf(copy, displaySetId)
  );
  private unsubscribeFromCatalog?: () => void;
  // Remember when an assignment or pending open was created. An ID may
  // return after removal, but an old layout must never display its new owner.
  // No saved layout or display set is retained by this history.
  private contentVersion = 0;
  private savedAt = new WeakMap<object, number>();
  private removedAt = new Map<string, number>();
  /** By discarded copy, the stored findings that it took the place of. */
  private discardedCopies = new Map<string, (displaySetId: string) => boolean>();
  private readonly loads = new PaneLoads(
    () => this.servicesManager?.services?.displaySetService,
    () => this._refreshPaneLoadStates(),
    (id, loaded) => {
      if (loaded) {
        this._remountPanes(id);
      }
      this._syncLoads();
      this._refreshPaneLoadStates();
    }
  );
  private panePhases = new Map<string, PanePhase>();
  private paneLoadStates = new Map<string, PaneLoadState>();
  private paneRequests = new Map<string, PaneRequest>();
  private requestCounter = 0;
  /** Discarded with the layout, including when its replacement reuses every id. */
  private oneUpLayout?: ViewportGridState;
  // Only cells outside the current rectangle. Saved protocol stages have their own layouts.
  private hiddenByPosition = new Map<string, GridViewport>();
  private hiddenLayoutReady?: () => void;
  private pendingLayout?: { onReady?: () => void };
  /** Suppress delayed notifications after a layout is replaced, even with the same ids. */
  private layoutVersion = 0;

  constructor({
    servicesManager,
    extensionManager,
  }: {
    servicesManager: AppTypes.ServicesManager;
    extensionManager?: AppTypes.ExtensionManager;
  }) {
    super(ViewportGridService.EVENTS);
    this.servicesManager = servicesManager;
    this.extensionManager = extensionManager;
    this.presentationIdProviders = new Map();
  }

  // ---------------------------------------------------------------------------
  // State

  /** The state of the grid. Replaced, never changed, on every update. */
  public getState = (): ViewportGridState => this.state;

  /**
   * Calls `listener` after each change of the state; returns the function
   * that stops it. For `useSyncExternalStore`.
   */
  public subscribeToState = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  private _setState(state: ViewportGridState): void {
    if (state === this.state) {
      return;
    }
    this.state = state;
    this.stateListeners.forEach(listener => listener());
  }

  public getViewportState(viewportId: string): GridViewport | undefined {
    return this.state.viewports.get(viewportId);
  }

  /** The assignment of a pane; undefined for an empty pane. */
  public getAssignment(viewportId: string): PaneAssignment | undefined {
    return this.state.viewports.get(viewportId)?.assignment;
  }

  /** The requested pane and any other visible planes of the same explicit open.
   * Separate opens of the same collection have independent edit permissions. */
  public getReviewViewportIds(viewportId: string): string[] {
    const pane = this.state.viewports.get(viewportId);
    if (pane?.reviewId === undefined) {
      return pane?.assignment ? [viewportId] : [];
    }
    const ids = [viewportId];
    for (const other of this.state.viewports.values()) {
      if (other.viewportId !== viewportId && other.reviewId === pane.reviewId) {
        ids.push(other.viewportId);
      }
    }
    return ids;
  }

  public getActiveViewportId(): string | null {
    return this.state.activeViewportId;
  }

  public getActiveViewportOptionByKey(key: string): unknown {
    const { viewports, activeViewportId } = this.state;
    return viewports.get(activeViewportId)?.viewportOptions?.[key];
  }

  /**
   * Retrieves the display set instance UIDs that a viewport mounts.
   * @param viewportId The ID of the viewport.
   */
  public getDisplaySetsUIDsForViewport(viewportId: string): string[] | undefined {
    return this.state.viewports.get(viewportId)?.displaySetInstanceUIDs;
  }

  // ---------------------------------------------------------------------------
  // Presentation ids

  public addPresentationIdProvider(id: string, provider: PresentationIdProvider): void {
    this.presentationIdProviders.set(id, provider);
  }

  /**
   * Sets how the grid reads where the reader is in a pane. The grid holds no
   * live view. With a reader, closing a review of the images that the pane had
   * already returns to the slice that it was opened from.
   */
  public setViewReader(reader: ViewReader | undefined): void {
    this.readView = reader;
  }

  /**
   * Gets the presentation provider with the given id.
   */
  public getPresentationIdProvider(id: string): PresentationIdProvider {
    return this.presentationIdProviders.get(id);
  }

  public getPresentationId(id: string, viewportId: string): string | null {
    const viewport = this.state.viewports.get(viewportId);
    return this._getPresentationId(id, {
      viewport,
      viewports: this.state.viewports,
    }) as string | null;
  }

  private _getPresentationId(id, { viewport, viewports }) {
    const isUpdatingSameViewport = [...viewports.values()].some(
      v =>
        v.displaySetInstanceUIDs?.toString() === viewport.displaySetInstanceUIDs?.toString() &&
        v.viewportId === viewport.viewportId
    );

    const provider = this.presentationIdProviders.get(id);
    if (provider) {
      return provider(id, {
        viewport,
        viewports,
        isUpdatingSameViewport,
        servicesManager: this.servicesManager,
      } as never);
    }
    return null;
  }

  public getPresentationIds({ viewport, viewports }) {
    return Array.from(this.presentationIdProviders.keys()).reduce((acc, id) => {
      const value = this._getPresentationId(id, { viewport, viewports });
      if (value !== null) {
        acc[id] = value;
      }
      return acc;
    }, {});
  }

  // ---------------------------------------------------------------------------
  // Active viewport, readiness, size

  public publishViewportOnDropHandled(eventData) {
    this._broadcastEvent(this.EVENTS.VIEWPORT_ONDROP_HANDLED, { eventData });
  }

  public setActiveViewportId(id: string) {
    if (id === this.getActiveViewportId()) {
      return;
    }
    const version = this.layoutVersion;
    this._setState({ ...this.state, activeViewportId: id });

    // After React renders the new active viewport.
    setTimeout(() => {
      if (this.layoutVersion !== version || this.getActiveViewportId() !== id) {
        return;
      }
      this._broadcastEvent(this.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED, {
        viewportId: id,
      });
    }, 0);
  }

  public markViewportReady(viewportId: string, assignment: PaneAssignment): void {
    const pane = this.state.viewports.get(viewportId);
    // A pane id can outlive both the layout and the display set it showed.
    if (!pane || pane.isReady || !assignment || pane.assignment !== assignment) {
      return;
    }
    const viewports = new Map(this.state.viewports);
    viewports.set(viewportId, { ...pane, isReady: true });
    this._setState({ ...this.state, viewports });

    this._finishLayoutIfReady();
  }

  private _finishLayoutIfReady(): void {
    const version = this.layoutVersion;
    if (this.pendingLayout && this.getGridViewportsReady()) {
      const { onReady } = this.pendingLayout;
      this.pendingLayout = undefined;
      this._broadcastEvent(this.EVENTS.VIEWPORTS_READY, {});
      if (this.layoutVersion === version) {
        onReady?.();
      }
    }
  }

  /** All nonempty panes have committed their requested images and scalar layers. */
  public getGridViewportsReady(): boolean {
    for (const pane of this.state.viewports.values()) {
      if (pane.pendingDisplaySetIds?.length) {
        return false;
      }
    }
    const panes = Array.from(this.state.viewports.values()).filter(pane => pane.assignment?.source);
    return (
      panes.length > 0 &&
      panes.every(
        pane =>
          pane.isReady &&
          pane.displaySetInstanceUIDs.length === getAssignmentDisplaySetIds(pane.assignment).length
      )
    );
  }

  public setViewportGridSizeChanged() {
    this._broadcastEvent(this.EVENTS.GRID_SIZE_CHANGED, {
      state: this.state,
    });
  }

  // ---------------------------------------------------------------------------
  // Roles and eligibility

  /**
   * How a display set opens in a pane: `source`, `layer` or `collection`.
   *
   * The role follows the name of its SOP class handler (`handlerNames`):
   * `segmentation`, `rtStructureSet` and a measurement `structuredReport` are
   * collections, `parametricMap` a layer, and the others sources. A text SR,
   * which has a viewport of its own, is a source. The `viewportGrid.openRoles`
   * customization (`{ [handlerName]: role }`) changes the role of a name.
   */
  public getOpenRole(displaySetId: string): PaneRole {
    const displaySet = this._getDisplaySet(displaySetId);
    if (!displaySet || displaySet.unsupported) {
      return 'source';
    }
    const handlerName = this._getHandlerName(displaySet);
    const customRoles = this._getCustomization('viewportGrid.openRoles');
    const roles = {
      ...DEFAULT_OPEN_ROLES,
      ...(customRoles && typeof customRoles === 'object' ? customRoles : {}),
    } as Record<string, PaneRole>;

    let role: PaneRole | undefined = handlerName ? roles[handlerName] : undefined;
    if (!role && !handlerName) {
      role =
        displaySet.Modality === 'SR' ? 'collection' : MODALITY_ROLES[displaySet.Modality as string];
    }
    if (
      role === 'collection' &&
      (handlerName === 'structuredReport' || (!handlerName && displaySet.Modality === 'SR')) &&
      !displaySet.isImagingMeasurementReport
    ) {
      // A report that is not a measurement report has a viewport of its own.
      role = 'source';
    }
    return role === 'layer' || role === 'collection' ? role : 'source';
  }

  /**
   * Whether the display set `displaySetId` (a collection or a layer) can be
   * shown on the display set `sourceDisplaySetId`, from the metadata alone, so
   * that it can be asked before the data loads and with no viewport.
   *
   * The `viewportGrid.isEligible` customization replaces the rule: a function
   * of `{ displaySet, sourceDisplaySet, references, servicesManager,
   * isEligibleByMetadata }` that returns a boolean, or undefined to keep the
   * default rule ({@link isEligibleByMetadata}). The same rule decides the
   * panes of a shared collection; the overlay menus and the Cornerstone scope
   * can ask it as well.
   *
   * @param references - the display sets that the display set references, when known
   * @param options.shared - use the frame of each report source for a shared collection.
   * Opening a review still chooses the images named by the report.
   */
  public isEligible(
    displaySetId: string,
    sourceDisplaySetId: string,
    references: string[] = [],
    { shared = false } = {}
  ): boolean {
    const displaySet = this._getDisplaySet(displaySetId);
    const sourceDisplaySet = this._getDisplaySet(sourceDisplaySetId);
    if (!displaySet || !sourceDisplaySet) {
      return false;
    }
    const context: EligibilityContext = {
      displaySet,
      sourceDisplaySet,
      references,
      servicesManager: this.servicesManager,
      isEligibleByMetadata: () =>
        isEligibleByMetadata({
          displaySet,
          sourceDisplaySet,
          references,
          sharedReportSources:
            shared && displaySet.isImagingMeasurementReport
              ? references.map(id => this._getDisplaySet(id))
              : undefined,
        }),
    };
    const custom = this._getCustomization('viewportGrid.isEligible');
    if (typeof custom === 'function') {
      const result = (custom as (context: EligibilityContext) => unknown)(context);
      if (typeof result === 'boolean') {
        return result;
      }
    }
    return context.isEligibleByMetadata();
  }

  // ---------------------------------------------------------------------------
  // Opening and assigning

  /**
   * Shows a display set in a pane.
   *
   * - A source shows in the pane. In a hanging protocol layout, the other
   *   panes that show the same display set selector take it too, each with
   *   its own options (an MPR).
   * - A collection (a SEG, an RTSTRUCT, a measurement SR) shows on the display
   *   set that it references, as a read-only review: its collection, whose id
   *   is the display set UID, has `view` access, and the opened pane does not
   *   edit (`editing: false`). It loads in the background. The review belongs to
   *   the opened pane alone, unless `share: 'compatible'` shows it in every
   *   pane whose source it is eligible for, now and later. `closeReview`
   *   returns the pane to what it showed before, and `keepReview` keeps the
   *   findings in the viewer.
   * - A layer (a parametric map) loads, and then draws over the display set
   *   that it references.
   *
   * The source of a collection or a layer is the source of the pane when it is
   * eligible, else the one display set that it references. With more than one,
   * the grid does not choose: the result is `ambiguous`, the pane shows the
   * candidates, and `open(viewportId, displaySetId, { source })` chooses.
   *
   * @returns once the display set shows and its data loaded, or the open failed
   */
  public open(
    viewportId: string,
    displaySetId: string,
    options: OpenOptions = {}
  ): Promise<OpenResult> {
    return this._open(viewportId, displaySetId, options);
  }

  private async _open(
    viewportId: string,
    displaySetId: string,
    options: RequestOptions
  ): Promise<OpenResult> {
    if (!this.state.viewports.has(viewportId)) {
      return { status: 'rejected', code: 'NO_VIEWPORT', reason: `No viewport ${viewportId}` };
    }
    if (!this._getDisplaySet(displaySetId)) {
      return {
        status: 'rejected',
        code: 'NO_DISPLAY_SET',
        reason: `No display set ${displaySetId}`,
      };
    }

    // An open is a request to load again.
    // Validate a protocol drop before superseding an outstanding series choice.
    const role = this.getOpenRole(displaySetId);
    let sourceInputs: PaneInput[];
    if (role === 'source') {
      try {
        sourceInputs = this._inputsForSource(viewportId, displaySetId);
      } catch (error) {
        if (error instanceof OpenRejection) {
          return { status: 'rejected', code: error.code, reason: error.message };
        }
        throw error;
      }
    }
    this.loads.forgetFailure(displaySetId);
    const request = this._beginRequest(viewportId, displaySetId, options);
    const isCurrent = () => this.paneRequests.get(viewportId)?.id === request.id;

    try {
      if (role === 'source') {
        const inputs = sourceInputs;
        this._openSource(inputs, viewportId, displaySetId, options);
        this._commitReview(inputs, viewportId, request.id);
        return this._finishRequest(viewportId, request.id, {
          status: 'opened',
          assignments: this._assignmentsOf(inputs),
        });
      }

      const resolved = await Promise.race([
        this._chooseSource(viewportId, displaySetId, options, isCurrent),
        request.ended.then((): OpenResult => ({ status: 'aborted' })),
      ]);
      if (!isCurrent()) {
        return { status: 'aborted' };
      }
      if ('status' in resolved) {
        if (resolved.status === 'ambiguous') {
          this._setPanePhase(viewportId, {
            status: 'ambiguous',
            displaySetId,
            candidates: resolved.candidates,
          });
          return resolved;
        }
        if (options.layout && resolved.status === 'rejected') {
          // There is no interactive caller to report a layout error.
          throw new Error(resolved.reason);
        }
        return this._finishRequest(viewportId, request.id, resolved);
      }

      const { source, references } = resolved;
      const currentSource = this._layoutPane(viewportId)?.assignment?.source;
      // A layout supplied its own pane matches. Keep their display options
      // and resolve all findings together, within this cancellable request.
      const inputs = options.layout
        ? [
            this._inputFromUpdate({
              viewportId,
              viewportOptions: this._layoutPane(viewportId).viewportOptions,
              displaySetInstanceUIDs: [source, ...options.layout.displaySetIds],
              displaySetOptions: [
                {},
                ...options.layout.displaySetIds.map(id => options.layout.optionsById.get(id)),
              ],
            }),
          ]
        : source === currentSource
          ? [this._inputForPane(this._layoutPane(viewportId))]
          : this._inputsForSource(viewportId, source);

      // The state of the pane that this open is the first to change.
      let returnsTo: PaneBeforeReview | undefined;
      if (role === 'collection') {
        const collectionId = options.collectionId ?? displaySetId;
        const target = inputs.find(input => input.viewportId === viewportId);
        const access = options.access ?? 'view';
        const sourceDisplaySetIds = unique([source, ...references]);
        const existing = this.shares.get(collectionId);
        if (options.share === 'compatible' && (!existing || existing.fromOpen)) {
          this.shares.set(collectionId, {
            fromOpen: true,
            collectionId,
            displaySetId,
            sourceDisplaySetIds,
            access,
          });
        }
        const previous = this._layoutPane(viewportId);
        // Findings are not added over their own working copy. They take its
        // place as a review, and closing that brings the copy back.
        const add = options.add && !this.reviews.hasCopyOf(previous, displaySetId, collectionId);
        const continuing =
          options.view?.initialViewReference &&
          !options.layout &&
          access === 'view' &&
          !options.editing &&
          previous?.assignment?.display?.editing === false &&
          previous.assignment.opened === displaySetId &&
          this._followFinding(inputs, target, collectionId);
        if (!continuing && target?.assignment) {
          if (source === currentSource && !add && this.reviews.isReplaced(previous)) {
            target.assignment = this.reviews.end(target.assignment, previous);
          }
          target.reviewId = this.reviews.start(
            previous,
            { request: request.id, displaySetId, sourceDisplaySetIds },
            add
          );
          const before = target.reviewId.before.get(viewportId);
          if (before?.pane === previous && source === currentSource) {
            returnsTo = before;
            returnsTo.view = this.readView?.(viewportId, source);
          }
        }
        const editing = options.editing ?? (add ? target?.assignment?.display?.editing : false);
        this._applyToTarget(inputs, viewportId, assignment => ({
          ...this.reviews.openCollection(assignment, displaySetId, collectionId, access, editing),
          view: options.view ? { ...assignment.view, ...options.view } : assignment.view,
        }));
        this._clearPanePhase(viewportId);
        this._commitReview(inputs, viewportId, request.id);
        // A share applies to the other panes too.
        this._recomputeSharing();
      } else {
        const sameSource = options.layout || source === currentSource;
        this._applyToTarget(inputs, viewportId, assignment => ({
          ...assignment,
          opened: displaySetId,
          view: options.view ? { ...assignment.view, ...options.view } : assignment.view,
          layers: [
            ...(sameSource ? assignment.layers || [] : []).filter(
              layer => layer.displaySetId !== displaySetId
            ),
            { displaySetId, appearance: options.appearance },
          ],
        }));
        this._clearPanePhase(viewportId);
        this._commit(inputs, { requestId: request.id });
      }

      const outcome = await Promise.race([
        this.loads.waitFor(displaySetId),
        request.ended.then((): LoadOutcome => 'aborted'),
      ]);
      if (!isCurrent()) {
        return { status: 'aborted' };
      }
      if (outcome === 'aborted') {
        return this._finishRequest(viewportId, request.id, { status: 'aborted' });
      }
      if (outcome === 'failed') {
        return this._finishRequest(
          viewportId,
          request.id,
          {
            status: 'failed',
            error: this.loads.errorFor(displaySetId) ?? new Error(`Loading ${displaySetId} failed`),
          },
          true
        );
      }
      // The loader can now name an image containing a finding. Apply it only
      // to the pane that asked to open this object, never to shared panes.
      if (!options.view) {
        const sourceDisplaySet = this._getDisplaySet(source);
        const initial =
          sourceDisplaySet && this._getDisplaySet(displaySetId)?.getInitialView?.(sourceDisplaySet);
        const pane = this._layoutPane(viewportId);
        // A source image index is meaningful in acquisition order. Reformat
        // layouts have their own center, axis and number of slices.
        const orientation = pane?.assignment?.view?.orientation;
        const canPosition =
          initial?.initialImageIdIndex === undefined ||
          ((!orientation || orientation === 'acquisition') &&
            pane?.viewportOptions?.viewportType !== 'volume3d');
        if (
          initial &&
          canPosition &&
          pane?.assignment?.opened === displaySetId &&
          pane.assignment.source === source
        ) {
          if (returnsTo) {
            // The reader can have moved on while the findings loaded.
            returnsTo.view = this.readView?.(viewportId, source) ?? returnsTo.view;
          }
          const input = this._inputForPane(pane);
          const { initialImageIdIndex, initialViewReference, ...view } =
            input.assignment.view ?? {};
          input.assignment = { ...input.assignment, view: { ...view, ...initial } };
          this._commit([input], { requestId: request.id, onlyIfChanged: true });
        }
      }
      return this._finishRequest(viewportId, request.id, {
        status: 'opened',
        assignments: this._assignmentsOf(inputs),
      });
    } catch (error) {
      if (!isCurrent()) {
        return { status: 'aborted' };
      }
      if (error instanceof OpenRejection) {
        return this._finishRequest(viewportId, request.id, {
          status: 'rejected',
          code: error.code,
          reason: error.message,
        });
      }
      const failure = toError(error);
      this._setPanePhase(viewportId, {
        status: 'failed',
        displaySetId,
        error: { message: failure.message },
      });
      return { status: 'failed', error: failure };
    }
  }

  /**
   * Sets what panes show. Each assignment replaces the assignment of its
   * pane, and the grid applies the shared collections to it. The panes keep
   * their layout options; the orientation of the view, when the assignment
   * gives one, becomes the orientation of the pane.
   *
   * Collections and layers that are not loaded load in the background; a
   * layer mounts when it is loaded (see `getPaneLoadState`).
   *
   * @throws when a pane is not in the grid, or an assignment has no source
   */
  public async setAssignments(assignments: PaneAssignment[]): Promise<void> {
    const missing = assignments.filter(
      assignment => !this.state.viewports.has(assignment?.viewportId)
    );
    if (missing.length) {
      throw new Error(
        `ViewportGridService.setAssignments: no viewport ${missing.map(a => a?.viewportId).join(', ')} in the grid`
      );
    }
    const withoutSource = assignments.filter(assignment => !assignment.source);
    if (withoutSource.length) {
      throw new Error(
        `ViewportGridService.setAssignments: the assignment of ${withoutSource.map(a => a.viewportId).join(', ')} has no source`
      );
    }
    const inputs = assignments.map(assignment => {
      const pane = this.state.viewports.get(assignment.viewportId);
      return { ...this._inputForPane(pane), assignment };
    });
    this._commit(inputs);
  }

  /** Changes display policy in place without superseding a pending open. */
  public setDisplays(changes: { viewportId: string; display: PaneDisplay }[]): void {
    const inputs = changes.map(({ viewportId, display }) => {
      const pane = this.state.viewports.get(viewportId);
      if (!pane?.assignment) {
        throw new Error(`No source in viewport ${viewportId}`);
      }
      const input = this._inputForPane(pane);
      input.assignment = { ...pane.assignment, display };
      return input;
    });
    this._commit(inputs, { keepRequests: true, onlyIfChanged: true });
  }

  /** Change only group membership, keeping pending opens, display options and
   * the same assignment. A restored layout re-enables its groups on mount.
   */
  public setSyncGroups(
    changes: { viewportId: string; syncGroups: GridViewportOptions['syncGroups'] }[]
  ): void {
    const inputs = changes.map(({ viewportId, syncGroups }) => {
      const pane = this.state.viewports.get(viewportId);
      if (!pane) {
        throw new Error(`Unknown viewport ${viewportId}`);
      }
      const input = this._inputForPane(pane);
      input.viewportOptions = { ...input.viewportOptions, syncGroups };
      return input;
    });
    this._commit(inputs, { keepRequests: true, onlyIfChanged: true });
  }

  /**
   * Sets the access of a collection in one pane, over its sharing: `hide`
   * keeps a shared collection out of the pane, and undefined lets the sharing
   * decide again.
   */
  public setCollectionAccess(
    viewportId: string,
    collectionId: string,
    access: CollectionAccess | undefined
  ): void {
    const pane = this.state.viewports.get(viewportId);
    if (!pane?.assignment) {
      return;
    }
    const explicit =
      explicitDisplayOf(
        pane.assignment.display,
        pane.assignment.display,
        pane.sharedCollectionIds
      ) || {};
    const collections = { ...(explicit.collections || {}) };
    if (access === undefined) {
      delete collections[collectionId];
    } else {
      collections[collectionId] = access;
    }
    const display: PaneDisplay = { ...explicit, collections };
    if (!Object.keys(collections).length) {
      delete display.collections;
    }
    const input = this._inputForPane(pane);
    const opened = pane.assignment.opened;
    const share = this.shares.get(collectionId);
    const removesReview =
      access === 'hide' &&
      opened &&
      (opened === collectionId ||
        share?.displaySetId === opened ||
        !!this._originalOf(share, opened));
    // Findings that were added over others leave those open.
    const below = removesReview ? this.reviews.below(pane.assignment, pane.reviewId) : undefined;
    if (removesReview) {
      if (pane.reviewId) {
        this.reviews.hide(pane, this.getLayoutState().viewports.values(), collectionId);
      }
      if (display.editing === false && !below && !this.reviews.isLocked(pane)) {
        delete display.editing;
      }
      if (this.paneRequests.get(viewportId)?.displaySetId === opened) {
        this._dropRequest(viewportId);
      }
    }
    if (access === 'hide' && display.drawTo === collectionId) {
      delete display.drawTo;
      delete display.activeSegmentationId;
    }
    input.assignment = {
      ...pane.assignment,
      opened: removesReview ? below?.displaySetId : opened,
      display,
    };
    input.reviewId = below;
    // The display is the caller's part already.
    input.displayOrigin = { ...pane, sharedCollectionIds: [] };
    this._commit([input], { keepRequests: true });
  }

  /**
   * The display set that a pane reviews: a SEG, an RTSTRUCT or a measurement SR
   * that was opened in the pane and shows there read-only. Undefined once it is
   * closed, removed or loaded.
   */
  public getReview(viewportId: string): string | undefined {
    return getReviewedFindings(this._layoutPane(viewportId));
  }

  /**
   * Whether a pane is view-only by itself: its display has `editing: false`, and
   * not just for the review that is open in it. Loading findings, closing them
   * and restoring a layout keep that.
   */
  public isLocked(viewportId: string): boolean {
    return this.reviews.isLocked(this._layoutPane(viewportId));
  }

  /**
   * Whether a pane shows stored findings that were opened but not loaded: they
   * are in the panes that opened them, and not yet findings of the viewer.
   */
  public isReviewed(viewportId: string, displaySetId: string): boolean {
    const pane = this._layoutPane(viewportId);
    const share = this.shares.get(displaySetId);
    return (
      pane?.assignment?.display?.collections?.[displaySetId] === 'view' &&
      (getReviewedFindings(pane) === displaySetId || !share || !!share.fromOpen)
    );
  }

  /**
   * Closes the review of a pane. The pane shows again what it showed before the
   * review, where the reader left it: its series, its layers and its findings.
   * The panes that a protocol moved to the images of the review return with it,
   * unless the reader has changed them since, and the projections of the review
   * in other panes close too. No other pane changes.
   *
   * A pane that has nothing to return to keeps the images of the review without
   * the findings: it was empty, another layout made it, or its series left the
   * study. Findings that were added over others leave those open. A load that
   * has not finished stops when no other pane needs it, and never brings the
   * review back.
   *
   * @returns whether the pane had a review to close
   */
  public closeReview(viewportId: string): boolean {
    const pane = this._layoutPane(viewportId);
    if (!getReviewedFindings(pane)) {
      return false;
    }
    const review = pane.reviewId;
    const below = this.reviews.below(pane.assignment, review);
    const projections = this._projectionsOf(pane);
    const inputs = projections.map(projection =>
      this._withoutShare(
        below ? this._inputBelow(projection, below) : this._inputBefore(projection),
        projection
      )
    );
    if (review && !below) {
      const closing = new Set(projections.map(projection => projection.viewportId));
      for (const [id, before] of review.before) {
        const moved = this._layoutPane(id);
        if (before.left && moved && !closing.has(id) && isSameContent(moved, before.left)) {
          const input = this._inputReturning(before, moved.viewportOptions);
          if (input) {
            inputs.push(input);
          }
        }
      }
    }
    this.reviews.finish(review, 'closed');
    this._commit(inputs);
    return true;
  }

  /**
   * Keeps the findings of a review in the viewer. They stay read-only and, like
   * every shared collection, show in each pane whose source they are eligible
   * for, now and later. The review ends where it is: the pane keeps its images,
   * and can be edited again unless it was view-only before the review.
   *
   * @param displaySetId - other read-only findings of the pane than the ones it reviews
   * @returns whether the pane showed these findings
   */
  public keepReview(viewportId: string, displaySetId = this.getReview(viewportId)): boolean {
    const pane = this._layoutPane(viewportId);
    if (!displaySetId || pane?.assignment?.display?.collections?.[displaySetId] !== 'view') {
      return false;
    }
    const review = this.reviews.find(pane, displaySetId);
    const share = this.shares.get(displaySetId);
    this.shares.set(displaySetId, {
      collectionId: displaySetId,
      displaySetId,
      sourceDisplaySetIds: unique([
        pane.assignment.source,
        ...(review?.sourceDisplaySetIds ?? []),
        ...(share?.sourceDisplaySetIds ?? []),
      ]),
      access: 'view',
    });
    if (getReviewedFindings(pane) === displaySetId) {
      const below = this.reviews.below(pane.assignment, review);
      const inputs = this._projectionsOf(pane).map(projection =>
        below ? this._inputBelow(projection, below) : this._inputEnding(projection)
      );
      this.reviews.finish(review, 'ended');
      this._commit(inputs, { keepRequests: true });
    } else {
      this.reviews.finish(review, 'ended');
    }
    this._recomputeSharing();
    return true;
  }

  /** The panes that show the same review, hidden ones included. */
  private _projectionsOf(pane: GridViewport): GridViewport[] {
    return Array.from(this.getLayoutState().viewports.values()).filter(
      other =>
        other.viewportId === pane.viewportId ||
        (pane.reviewId && other.reviewId === pane.reviewId && getReviewedFindings(other))
    );
  }

  /** Ends the review of a pane where it is. */
  private _inputEnding(pane: GridViewport): PaneInput {
    return {
      ...this._inputForPane(pane),
      assignment: this.reviews.end(pane.assignment, pane),
    };
  }

  /** Ends the findings that a pane opened last, over others. */
  private _inputBelow(pane: GridViewport, below: PaneReview): PaneInput {
    return {
      ...this._inputForPane(pane),
      assignment: this.reviews.endOver(pane.assignment, below),
      reviewId: below,
    };
  }

  /** Returns a pane to what it showed before its review, or ends the review where it is. */
  private _inputBefore(pane: GridViewport): PaneInput {
    const before = pane.reviewId?.before.get(pane.viewportId);
    // Another protocol can use the id of the pane for another kind of viewport.
    const fits =
      !this.state.isHangingProtocolLayout ||
      before?.pane.viewportOptions.viewportType === pane.viewportOptions.viewportType;
    return (
      (before && fits && this._inputReturning(before, pane.viewportOptions)) ||
      this._inputEnding(pane)
    );
  }

  /** Applies to a pane that comes back what became of its review since. */
  private _settleReview(input: PaneInput): void {
    const { assignment, displayOrigin, viewportOptions } = input;
    if (
      displayOrigin?.reviewId &&
      assignment &&
      assignment.opened === displayOrigin.assignment?.opened
    ) {
      input.assignment = this.reviews.restore({ ...displayOrigin, assignment, viewportOptions });
    }
  }

  /** The input that brings a pane back. Undefined when its source left the study. */
  private _inputReturning(
    before: PaneBeforeReview,
    currentOptions: GridViewportOptions
  ): PaneInput | undefined {
    const { pane } = before;
    const { input } = this._inputFromLayoutResult(pane, pane.viewportId, this.state);
    this._settleReview(input);
    let { assignment } = input;
    if (!assignment) {
      return undefined;
    }
    // A copy that was discarded in the meantime left a review of its original.
    const lostCopy =
      !getReviewedFindings(pane) && getReviewedFindings({ ...pane, assignment }) !== undefined;
    if (before.reviewed || lostCopy) {
      assignment = this.reviews.end(assignment, pane);
    }
    if (before.view) {
      assignment = { ...assignment, view: { ...assignment.view, ...before.view } };
    }
    return {
      ...input,
      assignment,
      viewportOptions: withPaneSettings(input.viewportOptions, currentOptions),
      returns: true,
    };
  }

  /**
   * An open that shares its findings shows them in the other panes for as long
   * as the grid has the share. The pane that closes them leaves them out.
   */
  private _withoutShare(input: PaneInput, pane: GridViewport): PaneInput {
    const id = getReviewedFindings(pane);
    const { assignment } = input;
    if (
      !this.shares.get(id)?.fromOpen ||
      assignment.display?.collections?.[id] === 'view' ||
      !this._sharedCollectionsFor(assignment)[id]
    ) {
      return input;
    }
    const collections: PaneDisplay['collections'] = {
      ...assignment.display?.collections,
      [id]: 'hide',
    };
    return {
      ...input,
      assignment: { ...assignment, display: { ...assignment.display, collections } },
    };
  }

  /**
   * Shares a collection: every pane whose source or layer the collection is
   * eligible for shows it with the given access, the panes of the grid now and
   * the panes made later, until `unshareCollection`. A pane that sets the
   * collection itself keeps its own access.
   *
   * @param share.replaces - for a working copy, the stored collection that it
   *   takes the place of
   * @param share.isCopyOf - whether it takes the place of other stored findings
   *   as well: a version that the copy was saved as. The grid asks this of the
   *   display set that has the id now, so an id that is used again never counts
   */
  public shareCollection(share: {
    replaces?: string;
    isCopyOf?: GridShare['isCopyOf'];
    collectionId: string;
    displaySetId: string;
    sourceDisplaySetIds?: string[];
    access?: Exclude<CollectionAccess, 'hide'>;
  }): void {
    if (!share?.collectionId || !share.displaySetId) {
      throw new Error(
        'ViewportGridService.shareCollection: collectionId and displaySetId are required'
      );
    }
    this.shares.set(share.collectionId, {
      ...(share.replaces && { replaces: share.replaces }),
      ...(share.isCopyOf && { isCopyOf: share.isCopyOf }),
      collectionId: share.collectionId,
      displaySetId: share.displaySetId,
      sourceDisplaySetIds: unique(share.sourceDisplaySetIds || []),
      access: share.access ?? 'view',
    });
    this._recomputeSharing();
  }

  public unshareCollection(collectionId: string): void {
    if (!this.shares.delete(collectionId)) {
      return;
    }
    this._recomputeSharing();
  }

  /**
   * Forget a discarded collection everywhere, including panes hidden by one-up
   * and layout snapshots restored later. Unsharing alone keeps explicit edits.
   */
  public forgetCollection(collectionId: string, originalId?: string): void {
    const share = this.shares.get(collectionId);
    const original = originalId ?? share?.replaces;
    if (original && original !== 'default') {
      this.discardedCopies.set(
        collectionId,
        id => id === original || this._originalOf(share, id) === id
      );
    }
    this._removeContent([collectionId]);
  }

  public isCollectionShared(collectionId: string): boolean {
    return this.shares.has(collectionId);
  }

  public getCollectionShares(): CollectionShare[] {
    return Array.from(this.shares.values()).map(({ fromOpen, isCopyOf, ...share }) => ({
      ...share,
      sourceDisplaySetIds: [...share.sourceDisplaySetIds],
    }));
  }

  /** The state of an open or a load of the pane; undefined when there is none. */
  public getPaneLoadState(viewportId: string): PaneLoadState | undefined {
    return this.paneLoadStates.get(viewportId);
  }

  /**
   * Chooses the source of the open of the pane that is `ambiguous`, and runs
   * it again with that source and its other options.
   */
  public async chooseSource(viewportId: string, sourceDisplaySetId: string): Promise<OpenResult> {
    const request = this.paneRequests.get(viewportId);
    if (!request || this.panePhases.get(viewportId)?.status !== 'ambiguous') {
      return {
        status: 'rejected',
        code: 'NO_CHOICE',
        reason: `No choice to make in ${viewportId}`,
      };
    }
    return this._open(viewportId, request.displaySetId, {
      ...request.options,
      source: sourceDisplaySetId,
    });
  }

  /** Runs the failed or ambiguous open of the pane again, or its failed loads. */
  public async retry(viewportId: string): Promise<OpenResult | void> {
    const phase = this.panePhases.get(viewportId);
    const request = this.paneRequests.get(viewportId);
    if (request && phase) {
      return request.retry();
    }
    const pane = this.state.viewports.get(viewportId);
    if (!pane) {
      return;
    }
    for (const displaySetId of this._paneLoadIds(pane)) {
      this.loads.forgetFailure(displaySetId);
    }
    if (request) {
      return request.retry();
    }
    this._syncLoads();
    this._refreshPaneLoadStates();
  }

  /**
   * Dismiss the indicated request or load in this pane, keeping its source. A
   * review that did not load closes: see `closeReview`.
   */
  public cancel(viewportId: string): void {
    const pane = this._layoutPane(viewportId);
    const request = this.paneRequests.get(viewportId);
    const phase = this.panePhases.get(viewportId);
    const displaySetId = this.paneLoadStates.get(viewportId)?.displaySetId ?? request?.displaySetId;
    if (request?.displaySetId === displaySetId) {
      this._dropRequest(viewportId);
    }
    if (phase || !pane?.assignment || !displaySetId) {
      if (pane?.pendingDisplaySetIds) {
        this._commit([this._inputForPane(pane)]);
      }
      this._refreshPaneLoadStates();
      this._finishLayoutIfReady();
      return;
    }

    const removed = new Set([displaySetId]);
    const hidden: Record<string, CollectionAccess> = {};
    for (const [id, share] of this.shares) {
      if (share.displaySetId !== displaySetId || share.replaces) {
        continue;
      }
      removed.add(id);
      // A pending open publishes its collection to compatible panes immediately.
      // Withdraw it only if no other pane chose it independently. An explicit
      // shareCollection stays in force until its owner takes it back.
      if (
        share.fromOpen &&
        pane.assignment.opened === displaySetId &&
        !this._hasOtherReview(viewportId, share)
      ) {
        this.shares.delete(id);
      } else {
        hidden[id] = 'hide';
      }
    }
    if (getReviewedFindings(pane) === displaySetId && !Object.keys(hidden).length) {
      this.closeReview(viewportId);
      this._recomputeSharing();
      return;
    }
    const input = this._withoutContent(pane, removed);
    if (input.assignment && Object.keys(hidden).length) {
      const display = input.assignment.display;
      input.assignment.display = {
        ...display,
        collections: { ...display?.collections, ...hidden },
      };
    }
    this._commit([input], { keepRequests: true });
    this._recomputeSharing();
  }

  private _hasOtherReview(viewportId: string, share: CollectionShare): boolean {
    for (const pane of this.getLayoutState().viewports.values()) {
      if (pane.viewportId === viewportId || !pane.assignment) {
        continue;
      }
      const { opened, display } = pane.assignment;
      const access = display?.collections?.[share.collectionId];
      if (
        opened === share.displaySetId ||
        (access && access !== 'hide' && !pane.sharedCollectionIds?.includes(share.collectionId))
      ) {
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  /**
   * Sets the layout. `findOrCreateViewport(position, positionId)`
   * gives the pane of each position: a pane of a stored layout, or a protocol match
   * `{ displaySetInstanceUIDs, viewportOptions, displaySetOptions }`, or an
   * `assignment` with `viewportOptions`. A pane that keeps its viewport id and
   * its display sets keeps its assignment.
   *
   * @param numCols, numRows - the number of columns and rows to apply
   */
  public setLayout(options: LayoutOptions): void {
    this._setLayout(options);
  }

  /**
   * Change the grid dimensions, preserving assignments by position. Reserve
   * returning cells before asking the protocol to fill any genuinely new ones.
   */
  public resizeLayout({
    numRows,
    numCols,
    isHangingProtocolLayout = false,
    createViewport,
  }: Pick<LayoutOptions, 'numRows' | 'numCols' | 'isHangingProtocolLayout'> & {
    createViewport?: (inDisplay: string[]) => Partial<GridViewport>;
  }): void {
    const hidden = new Map(this.hiddenByPosition);
    for (const pane of this.getLayoutState().viewports.values()) {
      if (/^\d+-\d+$/.test(pane.positionId)) {
        hidden.set(pane.positionId, pane);
      }
    }

    const retained = new Map<string, GridViewport>();
    const inDisplay = new Set<string>();
    const reserve = (pane: Partial<GridViewport>) => {
      const ids = pane.pendingDisplaySetIds ?? pane.displaySetInstanceUIDs ?? [];
      const removed = this._removedSince(pane.pendingDisplaySetIds ?? pane.assignment);
      for (const id of ids) {
        if (id && !removed.has(id)) {
          inDisplay.add(id);
        }
      }
    };
    for (const [position, pane] of hidden) {
      const [col, row] = position.split('-').map(Number);
      if (col < numCols && row < numRows) {
        retained.set(position, pane);
        hidden.delete(position);
        reserve(pane);
      }
    }

    this._setLayout(
      {
        numRows,
        numCols,
        isHangingProtocolLayout,
        findOrCreateViewport: (_, position) => {
          const existing = retained.get(position);
          if (existing) {
            return existing;
          }
          const pane = createViewport?.([...inDisplay]) ?? {};
          reserve(pane);
          return pane;
        },
      },
      { kind: 'resize', hidden }
    );
  }

  /**
   * Return the complete layout for protocol matches and saved layouts.
   * A one-up pane keeps its current findings and the original position.
   */
  public getLayoutState(): ViewportGridState {
    if (!this.oneUpLayout) {
      return this.state;
    }
    const { activeViewportId } = this.oneUpLayout;
    const active = this.getViewportState(activeViewportId);
    const { x, y, width, height, positionId } = this.oneUpLayout.viewports.get(activeViewportId);
    const viewports = new Map(this.oneUpLayout.viewports);
    viewports.set(activeViewportId, { ...active, x, y, width, height, positionId });
    return { ...this.oneUpLayout, viewports };
  }

  /** Expand the active pane or restore the panes hidden by that action. */
  public toggleOneUp(onRestored?: () => void): void {
    if (this.oneUpLayout) {
      const pending = this.hiddenLayoutReady;
      this.hiddenLayoutReady = undefined;
      this._setLayout(
        this._savedLayoutOptions(this.getLayoutState(), () => {
          pending?.();
          onRestored?.();
        }),
        { kind: 'restoreOneUp' }
      );
      return;
    }
    const { activeViewportId, viewports, isHangingProtocolLayout } = this.state;
    const pane = viewports.get(activeViewportId);
    if (!pane || viewports.size < 2) {
      return;
    }
    this.hiddenLayoutReady = this.pendingLayout?.onReady;
    this._setLayout(
      {
        activeViewportId,
        numRows: 1,
        numCols: 1,
        isHangingProtocolLayout,
        findOrCreateViewport: () => pane,
      },
      { kind: 'oneUp', layout: this.state }
    );
  }

  /** Reapply current sharing and reload missing layers on a saved layout. */
  /** Take a mode-local snapshot, including cells temporarily hidden by a resize. */
  public captureLayout(): ViewportGridSnapshot {
    const grid = this.getLayoutState();
    return this.hiddenByPosition.size
      ? { ...grid, hiddenByPosition: new Map(this.hiddenByPosition) }
      : grid;
  }

  public restoreLayout(state: ViewportGridSnapshot, onReady?: () => void): void {
    this._setLayout(this._savedLayoutOptions(state, onReady), {
      kind: 'replace',
      hidden: state.hiddenByPosition,
    });
  }

  private _savedLayoutOptions(state: ViewportGridState, onReady?: () => void): LayoutOptions {
    const panes = Array.from(state.viewports.values());
    return {
      ...state.layout,
      layoutOptions: panes,
      activeViewportId: state.activeViewportId,
      isHangingProtocolLayout: state.isHangingProtocolLayout,
      findOrCreateViewport: position => panes[position],
      onReady,
    };
  }

  private _setLayout(
    {
      numCols,
      numRows,
      layoutOptions = [],
      layoutType = 'grid',
      activeViewportId = undefined,
      findOrCreateViewport = undefined,
      isHangingProtocolLayout = false,
      origins,
      onReady,
    }: LayoutOptions,
    transition: LayoutTransition = { kind: 'replace' }
  ) {
    const prevState = this.state;
    const prevViewportIds = new Set(prevState.viewports.keys());
    const previousLayout = this.getLayoutState();
    // A client-generated display set can be replaced under the same id.
    const hasOptions = layoutOptions?.length;
    const viewports: GridViewports = new Map();
    const opens = new Map<string, RequestOptions['layout']>();

    for (let row = 0; row < numRows; row++) {
      for (let col = 0; col < numCols; col++) {
        const position = col + row * numCols;
        if (hasOptions && position >= layoutOptions.length) {
          continue;
        }
        const layoutOption = layoutOptions?.[position];

        let x: number, y: number, width: number, height: number;
        if (layoutOption) {
          ({ x, y, width, height } = layoutOption);
        } else {
          width = 1 / numCols;
          height = 1 / numRows;
          x = col * width;
          y = row * height;
        }

        const colIndex = Math.round(x * numCols);
        const rowIndex = Math.round(y * numRows);
        const positionId = layoutOption?.positionId || `${colIndex}-${rowIndex}`;

        const created = findOrCreateViewport ? findOrCreateViewport(position, positionId) : {};
        if (!created) {
          continue;
        }

        const viewportId =
          created.viewportOptions?.viewportId ||
          created.viewportId ||
          `viewport-${uuidv4().substring(0, 8)}`;
        const input = this._inputFromLayoutResult(
          created,
          viewportId,
          previousLayout,
          origins?.get(viewportId)
        );
        this._settleReview(input.input);
        if (input.openIds) {
          opens.set(viewportId, {
            displaySetIds: input.openIds,
            optionsById: input.input.optionsById,
          });
        }

        const pane = this._buildPane({
          base: {
            ...created,
            viewportId,
            positionId,
            x,
            y,
            width,
            height,
            isReady: false,
          } as GridViewport,
          previous: prevState.viewports.get(viewportId),
          input: input.input,
          viewports,
          presentation: 'keep',
        });
        if (input.openIds) {
          pane.pendingDisplaySetIds = [...input.openIds];
          this.savedAt.set(pane.pendingDisplaySetIds, this.contentVersion);
          pane.pendingDisplaySetOptions = Object.fromEntries(input.input.optionsById);
        }
        viewports.set(viewportId, pane);
      }
    }

    if (transition.kind === 'resize' && viewports.has(prevState.activeViewportId)) {
      activeViewportId = prevState.activeViewportId;
    }
    const nextActiveViewportId =
      activeViewportId ?? determineActiveViewportId(prevState, viewports);

    // A new layout makes the opens that have not finished stale.
    // One-up changes pane visibility, not the lifetime of their requests.
    if (transition.kind === 'resize') {
      this.hiddenByPosition = transition.hidden;
      this.hiddenLayoutReady = undefined;
      for (const id of this.paneRequests.keys()) {
        if (!viewports.has(id)) {
          this._dropRequest(id);
        }
      }
    } else if (transition.kind === 'replace') {
      this._dropAllRequests();
      if (transition.hidden) {
        this.hiddenByPosition = new Map(transition.hidden);
      }
    }
    this.oneUpLayout = transition.kind === 'oneUp' ? transition.layout : undefined;
    const version = ++this.layoutVersion;
    this.pendingLayout = { onReady };
    this._setState({
      ...prevState,
      activeViewportId: nextActiveViewportId,
      layout: {
        ...prevState.layout,
        numCols,
        numRows,
        layoutType,
      },
      viewports,
      isHangingProtocolLayout,
    });
    this._afterChange();

    setTimeout(() => {
      if (this.layoutVersion !== version) {
        return;
      }
      const state = this.state;
      const removedViewportIds = [...prevViewportIds].filter(id => !state.viewports.has(id));
      this._broadcastEvent(this.EVENTS.LAYOUT_CHANGED, {
        numCols,
        numRows,
      });
      if (this.layoutVersion !== version) {
        return;
      }
      this._broadcastEvent(this.EVENTS.GRID_STATE_CHANGED, {
        state,
        removedViewportIds,
      });
    }, 0);

    opens.forEach((layout, viewportId) => {
      if (this.layoutVersion === version && !this.paneRequests.has(viewportId)) {
        void this._open(viewportId, layout.displaySetIds[0], { layout });
      }
    });
  }

  public reset() {
    this.layoutVersion++;
    this._dropAllRequests();
    this.shares.clear();
    this.reviews.reset();
    this.loads.reset();
    this._setState(createDefaultState());
    this._refreshPaneLoadStates();
  }

  /**
   * The onModeExit must set the state of the viewport grid to a standard/clean
   * state, sharing and loads included. To implement store/recover of the
   * viewport grid, perform a state store in the mode or extension onModeExit,
   * and recover that data if appropriate in the onModeEnter of the mode or
   * extension.
   */
  public onModeEnter(): void {
    this.unsubscribeFromCatalog?.();
    const { displaySetService } = this.servicesManager.services;
    const removed = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SETS_REMOVED,
      ({ displaySetInstanceUIDs }: { displaySetInstanceUIDs: string[] }) =>
        this._removeContent(displaySetInstanceUIDs)
    );
    const added = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SETS_ADDED,
      ({ replacedDisplaySetInstanceUIDs }: { replacedDisplaySetInstanceUIDs?: string[] }) => {
        if (replacedDisplaySetInstanceUIDs?.length) {
          this._removeContent(replacedDisplaySetInstanceUIDs);
        }
      }
    );
    this.unsubscribeFromCatalog = () => {
      removed.unsubscribe();
      added.unsubscribe();
    };
  }

  private _removedSince(saved: PaneAssignment | string[] | undefined) {
    const version = this.savedAt.get(saved);
    return {
      has: (id: string) => {
        const removal = this.removedAt.get(id);
        if (removal === undefined) {
          return false;
        }
        // An explicit new assignment can already name a replacement row.
        return version === undefined
          ? !this._getDisplaySet(id) && !this.shares.has(id)
          : removal > version;
      },
    };
  }

  /** Drop a removed item from the grid, even from a pane hidden by one-up. */
  private _removeContent(ids: string[]): void {
    const removed = this._removeShares(ids);
    this.contentVersion++;
    removed.forEach(id => {
      this.removedAt.set(id, this.contentVersion);
      this.loads.forgetFailure(id);
    });
    const inputs: PaneInput[] = [];
    for (const pane of this.getLayoutState().viewports.values()) {
      const request = this.paneRequests.get(pane.viewportId);
      const phase = this.panePhases.get(pane.viewportId);
      const lostRequest =
        request &&
        (removed.has(request.displaySetId) ||
          removed.has(request.options.source) ||
          request.options.layout?.displaySetIds.some(id => removed.has(id)) ||
          phase?.candidates?.some(id => removed.has(id)) ||
          removed.has(pane.assignment?.source));
      if (lostRequest) {
        this._dropRequest(pane.viewportId);
      }
      if (pane.assignment || (lostRequest && pane.pendingDisplaySetIds)) {
        inputs.push(this._withoutContent(pane, removed));
      }
    }
    this._commit(inputs, { keepRequests: true, onlyIfChanged: true });
    this._finishLayoutIfReady();
  }

  private _removeShares(ids: string[]): Set<string> {
    const removed = new Set(ids);
    for (const [collectionId, share] of this.shares) {
      if (removed.has(share.displaySetId) || removed.has(collectionId)) {
        this.shares.delete(collectionId);
        // A copy owns its findings. Stop projecting it into other panes,
        // but keep the editor until the user discards the copy itself.
        if (!share.replaces) {
          removed.add(collectionId);
        }
        continue;
      }
      const sources = share.sourceDisplaySetIds.filter(id => !removed.has(id));
      if (sources.length !== share.sourceDisplaySetIds.length) {
        this.shares.set(collectionId, { ...share, sourceDisplaySetIds: sources });
      }
    }
    return removed;
  }

  private _withoutContent(pane: GridViewport, removed: Set<string>): PaneInput {
    const input = this._inputForPane(pane);
    if (pane.assignment) {
      const display = explicitDisplayOf(
        pane.assignment.display,
        pane.assignment.display,
        pane.sharedCollectionIds
      );
      input.assignment = withoutPaneContent(
        { ...pane.assignment, display },
        removed,
        this.discardedCopies,
        this.reviews.isLocked(pane)
      );
      input.displayOrigin = { ...pane, sharedCollectionIds: [] };
    }
    return input;
  }

  public onModeExit(): void {
    this.unsubscribeFromCatalog?.();
    this.unsubscribeFromCatalog = undefined;
    this.removedAt.clear();
    this.savedAt = new WeakMap();
    this.contentVersion = 0;
    this.discardedCopies.clear();
    this.reset();
  }

  // ---------------------------------------------------------------------------
  // The single path

  /** The input that keeps the pane as it is. */
  /** Internal work follows a pane while it is hidden by one-up. */
  private _layoutPane(viewportId: string): GridViewport | undefined {
    return this.state.viewports.get(viewportId) ?? this.oneUpLayout?.viewports.get(viewportId);
  }

  private _inputForPane(pane: GridViewport): PaneInput {
    return {
      viewportId: pane.viewportId,
      assignment: pane.assignment,
      viewportOptions: pane.viewportOptions,
      optionsById: this._optionsById(pane),
    };
  }

  private _optionsById(pane: GridViewport | undefined): Map<string, unknown> {
    const optionsById = new Map<string, unknown>();
    if (!pane) {
      return optionsById;
    }
    (pane.displaySetInstanceUIDs || []).forEach((id, index) => {
      optionsById.set(id, pane.displaySetOptions?.[index] ?? {});
    });
    Object.entries(pane.pendingDisplaySetOptions || {}).forEach(([id, options]) => {
      if (!optionsById.has(id)) {
        optionsById.set(id, options);
      }
    });
    return optionsById;
  }

  /**
   * The input of a hanging protocol match or drop. The
   * new viewport options merge over the old ones, which go when the update has
   * none outside a hanging protocol layout (a drop), and a hanging protocol
   * pane keeps its display set options. Undefined when the update lists no
   * source.
   */
  private _inputFromUpdate(update: ViewportUpdate): PaneInput | undefined {
    const state = this.state;
    const previous = this._layoutPane(update.viewportId);
    const displaySetIds = (update.displaySetInstanceUIDs || []).filter(Boolean);

    let previousOptions = previous?.viewportOptions;
    if ((previousOptions?.initialImageOptions as { useOnce?: boolean })?.useOnce) {
      // Options that were meant for the first mount only.
      previousOptions = { ...previousOptions, initialImageOptions: undefined };
    }
    let viewportOptions = mergeOptions<GridViewportOptions>(
      previousOptions as GridViewportOptions,
      update.viewportOptions
    );
    if (!update.viewportOptions && !state.isHangingProtocolLayout) {
      viewportOptions = withPaneSettings(
        { viewportId: viewportOptions.viewportId ?? update.viewportId },
        previousOptions
      );
    }

    let displaySetOptions = update.displaySetOptions?.length ? update.displaySetOptions : [];
    if (!displaySetOptions.length && state.isHangingProtocolLayout) {
      displaySetOptions = previous?.displaySetOptions || [];
    }
    const optionsById = this._optionsById(previous);
    displaySetIds.forEach((id, index) => {
      optionsById.set(id, displaySetOptions[index] ?? {});
    });

    if (!displaySetIds.length) {
      return { viewportId: update.viewportId, assignment: undefined, viewportOptions, optionsById };
    }
    const assignment = assignmentFromDisplaySetIds({
      viewportId: update.viewportId,
      displaySetIds,
      getRole: id => this.getOpenRole(id),
      view: viewFromViewportOptions(viewportOptions),
      policy: viewportOptions.display,
      previous: previous?.assignment,
      mountedIds: previous?.displaySetInstanceUIDs,
    });
    if (!assignment) {
      return undefined;
    }
    return { viewportId: update.viewportId, assignment, viewportOptions, optionsById };
  }

  /**
   * The input of a pane that `findOrCreateViewport` or a stored layout gives.
   * A pane of a stored layout keeps its assignment; a protocol match gets one,
   * and keeps what the pane with its viewport id showed when its source stays.
   */
  private _inputFromLayoutResult(
    created: Partial<GridViewport>,
    viewportId: string,
    prevState: ViewportGridState,
    remembered?: { pane: GridViewport; keepAddedLayers: boolean }
  ): { input: PaneInput; openIds?: string[] } {
    // The review of a saved pane can have been closed in another layout.
    const saved = created.assignment ? (created as GridViewport) : remembered?.pane;
    const before = saved && this.reviews.returnsTo(saved);
    const returning =
      before &&
      saved.viewportId === viewportId &&
      this._inputReturning(before, created.viewportOptions ?? saved.viewportOptions);
    if (returning) {
      return { input: returning };
    }

    const viewportOptions = { ...created.viewportOptions, viewportId };
    const displaySetIds = (created.displaySetInstanceUIDs || []).filter(Boolean);
    if (!displaySetIds.length && created.pendingDisplaySetIds?.length) {
      const removed = this._removedSince(created.pendingDisplaySetIds);
      if (created.pendingDisplaySetIds.some(removed.has)) {
        return { input: { viewportId, viewportOptions, optionsById: new Map() } };
      }
      const optionsById = this._optionsById(created as GridViewport);
      return {
        input: { viewportId, viewportOptions, optionsById },
        openIds: created.pendingDisplaySetIds,
      };
    }

    if (created.assignment?.source) {
      const assignmentIds = getAssignmentDisplaySetIds(created.assignment);
      const keepsAssignment =
        !created.displaySetInstanceUIDs ||
        (displaySetIds[0] === created.assignment.source &&
          displaySetIds.every(id => assignmentIds.includes(id)));
      if (keepsAssignment) {
        // Initial navigation is consumed by the first successful mount. When
        // restoring a layout, the reader's last position takes precedence.
        // A pending pane hidden by one-up still needs its initial target.
        const assignment = { ...created.assignment, viewportId };
        if (created.isReady) {
          if (assignment.view) {
            assignment.view = { ...assignment.view };
            delete assignment.view.initialViewReference;
            delete assignment.view.initialImageIdIndex;
          }
          delete viewportOptions.viewReference;
          delete viewportOptions.initialImageOptions;
        }
        return {
          input: {
            viewportId,
            assignment: this.removedAt.size
              ? withoutPaneContent(
                  assignment,
                  this._removedSince(created.assignment),
                  this.discardedCopies,
                  this.reviews.isLocked(created as GridViewport)
                )
              : assignment,
            viewportOptions,
            optionsById: this._optionsById(created as GridViewport),
            displayOrigin: created as GridViewport,
          },
        };
      }
    }

    const optionsById = new Map<string, unknown>();
    displaySetIds.forEach((id, index) => {
      optionsById.set(id, created.displaySetOptions?.[index] ?? {});
    });
    if (!displaySetIds.length) {
      return { input: { viewportId, assignment: undefined, viewportOptions, optionsById } };
    }

    const origin = created.assignment
      ? (created as GridViewport)
      : (remembered?.pane ?? prevState.viewports.get(viewportId));
    const previous =
      origin?.assignment && this.removedAt.size
        ? withoutPaneContent(
            origin.assignment,
            this._removedSince(origin.assignment),
            this.discardedCopies,
            this.reviews.isLocked(origin)
          )
        : origin?.assignment;
    // A protocol rematches its own slots. Keep user-added layers that had no
    // selector, including ones that finished loading before the stage changed.
    // A projection of the active source chooses its own layers. This must
    // also drop a pending layer that has not mounted yet. When restoring a
    // protocol cell, keep layers added outside the protocol.
    const originOptions = this._optionsById(origin);
    const mountedIds = !remembered
      ? origin?.displaySetInstanceUIDs
      : !remembered.keepAddedLayers
        ? getAssignmentDisplaySetIds(previous)
        : getAssignmentDisplaySetIds(previous).filter(
            (id, index) => index === 0 || (originOptions.get(id) as { id?: string })?.id
          );
    const assignment = assignmentFromDisplaySetIds({
      viewportId,
      displaySetIds,
      getRole: id => this.getOpenRole(id),
      view: viewFromViewportOptions(viewportOptions),
      policy: viewportOptions.display,
      previous,
      mountedIds,
    });
    if (!assignment) {
      // No source to draw yet: the pane opens its first display set once it is placed.
      return {
        input: { viewportId, assignment: undefined, viewportOptions, optionsById },
        openIds: displaySetIds,
      };
    }
    originOptions.forEach((options, id) => {
      if (!optionsById.has(id)) {
        optionsById.set(id, options);
      }
    });
    return {
      input: { viewportId, assignment, viewportOptions, optionsById, displayOrigin: origin },
    };
  }

  /**
   * Builds a pane: its assignment with the shared collections, the display sets
   * that it mounts (the source, and the layers that are loaded), their options,
   * and its presentation ids.
   *
   * `presentation` says how the presentation ids are assigned:
   * - `layout`: a pane of a new layout gets them, with itself in the grid;
   * - `update`: a pane whose display sets or options change gets them again,
   *   with its previous version in the grid; an unchanged pane keeps them;
   * - `keep`: the pane keeps the ids that it has (a stored layout).
   */
  private _buildPane({
    base,
    previous,
    input,
    viewports,
    presentation,
  }: {
    base: GridViewport;
    previous?: GridViewport;
    input: PaneInput;
    viewports: GridViewports;
    presentation: 'layout' | 'update' | 'keep';
  }): GridViewport {
    const { viewportId } = input;
    const viewportOptions: GridViewportOptions = {
      ...input.viewportOptions,
      viewportId,
    };
    const inputPresentationIds = viewportOptions.presentationIds;
    delete viewportOptions.presentationIds;

    let assignment: PaneAssignment | undefined;
    let sharedCollectionIds: string[] = [];
    if (input.assignment?.source) {
      const origin = input.displayOrigin ?? previous;
      const explicit = explicitDisplayOf(
        input.assignment.display,
        origin?.assignment?.display,
        origin?.sharedCollectionIds
      );
      // A restored assignment or a display update cannot grant edits in a view-only pane.
      const display =
        viewportOptions.display?.editing === false ? { ...explicit, editing: false } : explicit;
      const candidate = normalizeAssignment({ ...input.assignment, viewportId, display });
      const shared = withSharedCollections(
        candidate.display,
        this._sharedCollectionsFor(candidate)
      );
      sharedCollectionIds = shared.sharedCollectionIds;

      // The orientation of the view is the orientation of the pane; a view
      // without one keeps the orientation of the layout.
      const orientation = candidate.view?.orientation ?? viewportOptions.orientation;
      let view: PaneView | undefined = candidate.view;
      if (orientation !== undefined) {
        viewportOptions.orientation = orientation;
        view = { ...(view || {}), orientation };
      } else {
        delete viewportOptions.orientation;
      }
      assignment = normalizeAssignment({ ...candidate, view, display: shared.display });
    }

    const allIds = getAssignmentDisplaySetIds(assignment);
    const mountedIds = allIds.filter((id, index) => index === 0 || this.loads.isReady(id));
    const pendingDisplaySetOptions: Record<string, unknown> = {};
    allIds.forEach(id => {
      if (!mountedIds.includes(id) && input.optionsById.has(id)) {
        pendingDisplaySetOptions[id] = input.optionsById.get(id);
      }
    });

    const pane: GridViewport = {
      ...base,
      viewportId,
      displaySetInstanceUIDs: mountedIds,
      viewportOptions,
      displaySetOptions: mountedIds.length
        ? mountedIds.map(id => input.optionsById.get(id) ?? {})
        : [{}],
      displaySetSelectors: base.displaySetSelectors ?? [],
      viewportLabel: base.viewportLabel ?? null,
      isReady:
        !!base.isReady &&
        mountedIds.length === base.displaySetInstanceUIDs?.length &&
        mountedIds.every((id, index) => id === base.displaySetInstanceUIDs[index]),
    };
    delete pane.assignment;
    delete pane.reviewId;
    const origin = input.displayOrigin ?? previous;
    const sameReview =
      assignment?.opened &&
      assignment.opened === origin?.assignment?.opened &&
      assignment.source === origin.assignment.source;
    const review = input.reviewId ?? (sameReview ? origin.reviewId : undefined);
    if (review !== undefined && assignment?.opened) {
      pane.reviewId = review;
    }
    delete pane.sharedCollectionIds;
    delete pane.pendingDisplaySetOptions;
    delete pane.pendingDisplaySetIds;
    if (assignment) {
      pane.assignment = assignment;
      this.savedAt.set(assignment, this.contentVersion);
    }
    if (sharedCollectionIds.length) {
      pane.sharedCollectionIds = sharedCollectionIds;
    }
    if (Object.keys(pendingDisplaySetOptions).length) {
      pane.pendingDisplaySetOptions = pendingDisplaySetOptions;
    }

    const unchanged =
      previous &&
      isEqual(previous.displaySetInstanceUIDs, mountedIds) &&
      isEqual(
        { ...previous.viewportOptions, presentationIds: undefined },
        { ...viewportOptions, presentationIds: undefined }
      );
    if (
      inputPresentationIds &&
      (presentation === 'keep' || (presentation === 'update' && unchanged))
    ) {
      viewportOptions.presentationIds = inputPresentationIds;
    } else {
      viewportOptions.presentationIds = this.getPresentationIds({
        viewport: pane,
        // A pane of a layout is in the grid already; an updated pane is in it
        // as it was.
        viewports:
          presentation === 'update' && previous
            ? new Map(viewports).set(viewportId, previous)
            : new Map(viewports).set(viewportId, pane),
      });
    }
    return pane;
  }

  /**
   * Commits panes: each input becomes the pane of its viewport id, the last
   * input of a viewport id winning. Viewport ids that are not in the grid are
   * skipped.
   *
   * @param options.requestId - the open that commits; a commit stops the open
   *   of each pane that it changes, other than this one
   * @param options.keepRequests - the commit stops no open (sharing, a mount)
   * @param options.onlyIfChanged - skips the panes that stay the same, and
   *   publishes nothing when none changed
   */
  private _commit(
    inputs: PaneInput[],
    {
      requestId,
      keepRequests = false,
      onlyIfChanged = false,
    }: {
      requestId?: number;
      keepRequests?: boolean;
      onlyIfChanged?: boolean;
    } = {}
  ): GridViewport[] {
    const prevState = this.state;
    const viewports = new Map(prevState.viewports);
    const updated: GridViewport[] = [];
    const removedViewportIds: string[] = [];
    const lastInputs = new Map<string, PaneInput>();
    inputs.forEach(input => lastInputs.set(input.viewportId, input));

    // A protocol may update linked panes that are hidden in one-up. Retain
    // those assignments without mounting them or starting their loads.
    const fullLayout = this.oneUpLayout && this.getLayoutState();
    for (const [viewportId, input] of lastInputs) {
      const previous = prevState.viewports.get(viewportId) ?? fullLayout?.viewports.get(viewportId);
      if (!previous) {
        console.warn(`ViewportGridService: no viewport ${viewportId} in the grid`);
        continue;
      }
      const pane = this._buildPane({
        base: previous,
        previous,
        input,
        viewports: fullLayout?.viewports ?? viewports,
        presentation: input.returns ? 'keep' : 'update',
      });
      this.reviews.remember(pane);
      const changed = !isEqual(pane, previous);
      if (!changed && onlyIfChanged) {
        continue;
      }
      if (!keepRequests && this.paneRequests.get(viewportId)?.id !== requestId) {
        // Another change of the pane makes its open stale.
        this._dropRequest(viewportId);
      }
      if (fullLayout && !prevState.viewports.has(viewportId)) {
        fullLayout.viewports.set(viewportId, pane);
        continue;
      }
      const nextPane = changed ? pane : previous;
      viewports.set(viewportId, nextPane);
      updated.push(nextPane);
      if (!nextPane.displaySetInstanceUIDs.length) {
        removedViewportIds.push(viewportId);
      }
    }

    this.oneUpLayout = fullLayout;
    if (!updated.length) {
      this._syncLoads();
      this._refreshPaneLoadStates();
      return updated;
    }

    const version = this.layoutVersion;
    this._stopCineOfChangedPanes(prevState, viewports, updated);
    this._setState({ ...prevState, viewports });
    this._afterChange();

    const state = this.state;
    setTimeout(() => {
      if (this.layoutVersion !== version) {
        return;
      }
      this._broadcastEvent(ViewportGridService.EVENTS.GRID_STATE_CHANGED, {
        state,
        viewports: updated,
        removedViewportIds,
      });
    });
    return updated;
  }

  /**
   * Commits an open. Findings can take other panes of a protocol to their
   * images. The review remembers those panes, so that it returns them too.
   */
  private _commitReview(inputs: PaneInput[], viewportId: string, requestId: number): void {
    const review = inputs.find(input => input.viewportId === viewportId)?.reviewId;
    const moved = review
      ? inputs.filter(input => input.viewportId !== viewportId && !input.reviewId)
      : [];
    for (const input of moved) {
      const { viewportId: id } = input;
      const pane = this._layoutPane(id);
      const before = review.before.get(id);
      if (pane?.assignment && !(before?.left && isSameContent(pane, before.left))) {
        review.before.set(id, { pane });
      }
      // Findings never unlock a pane, wherever they take it.
      if (input.assignment && this.reviews.isLocked(pane)) {
        const display = { ...input.assignment.display, editing: false };
        input.assignment = { ...input.assignment, display };
      }
    }
    this._commit(inputs, { requestId });
    for (const { viewportId: id } of moved) {
      const before = review.before.get(id);
      if (before) {
        before.left = this._layoutPane(id);
      }
    }
  }

  /** Loads, and the load states of the panes, after the state changed. */
  private _afterChange() {
    this._syncLoads();
    this._refreshPaneLoadStates();
    this._finishLayoutIfReady();
  }

  /** Stop cine when a pane changes sources. */
  private _stopCineOfChangedPanes(
    prevState: ViewportGridState,
    viewports: GridViewports,
    updated: GridViewport[]
  ) {
    const cineService = this.servicesManager?.services?.cineService;
    if (!cineService?.getState || !cineService?.setCine) {
      return;
    }
    let cineState;
    try {
      cineState = cineService.getState();
    } catch {
      return;
    }
    for (const pane of updated) {
      const before = prevState.viewports.get(pane.viewportId)?.displaySetInstanceUIDs;
      const after = viewports.get(pane.viewportId)?.displaySetInstanceUIDs;
      const cine = cineState?.cines?.[pane.viewportId];
      if (cine?.isPlaying && !isEqual(before, after)) {
        cineService.setCine({
          id: pane.viewportId,
          frameRate: cine.frameRate ?? cineState.default?.frameRate ?? 24,
          isPlaying: false,
        });
      }
    }
  }

  /** The inputs of the panes that take `sourceId` when it opens in `viewportId`. */
  private _inputsForSource(viewportId: string, sourceId: string): PaneInput[] {
    const { hangingProtocolService } = this.servicesManager?.services || {};
    // The protocol may give a viewport by its options only.
    let updates: Array<Partial<ViewportUpdate>>;
    try {
      updates = hangingProtocolService?.getViewportsRequireUpdate
        ? (hangingProtocolService.getViewportsRequireUpdate(
            viewportId,
            sourceId,
            this.state.isHangingProtocolLayout
          ) as unknown as Array<Partial<ViewportUpdate>>)
        : undefined;
    } catch (error) {
      throw new OpenRejection('MISMATCH', toError(error).message);
    }
    if (!updates?.length) {
      updates = [{ viewportId, displaySetInstanceUIDs: [sourceId] }];
    }
    const inputs: PaneInput[] = [];
    for (const update of updates) {
      const id = update.viewportId ?? update.viewportOptions?.viewportId;
      if (!id || (!this.state.viewports.has(id) && !this.oneUpLayout?.viewports.has(id))) {
        continue;
      }
      const input = this._inputFromUpdate({ ...update, viewportId: id });
      if (input) {
        inputs.push(input);
      }
    }
    if (!inputs.some(input => input.viewportId === viewportId)) {
      const input = this._inputFromUpdate({ viewportId, displaySetInstanceUIDs: [sourceId] });
      if (input) {
        inputs.push(input);
      }
    }
    return inputs;
  }

  /**
   * A protocol can move several planes for one jump. Resolve the destination
   * against each plane's own review. A second open of the same report may be
   * read-only while its neighbor edits a copy.
   */
  private _followFinding(inputs: PaneInput[], target: PaneInput, collectionId?: string): boolean {
    const move = (input: PaneInput, id?: string) => {
      const pane = this._layoutPane(input.viewportId);
      const next = input.assignment;
      if (!pane?.assignment || !next) {
        return false;
      }
      const moved = this.reviews.followFinding(pane, next, id, findings =>
        this.isEligible(findings.displaySetId, next.source, findings.sourceDisplaySetIds)
      );
      if (!moved && input === target) {
        return false;
      }
      input.assignment = this.reviews.keepVisibility(pane.assignment, moved ?? next);
      if (moved) {
        input.reviewId = pane.reviewId;
      }
      return !!moved;
    };
    if (!target || !move(target, collectionId)) {
      return false;
    }
    for (const input of inputs) {
      if (input !== target) {
        move(input);
      }
    }
    return true;
  }

  private _openSource(
    inputs: PaneInput[],
    viewportId: string,
    displaySetId: string,
    options: OpenOptions
  ) {
    const target = inputs.find(input => input.viewportId === viewportId);
    if (!target?.assignment) {
      throw new OpenRejection('NO_SOURCE', `Nothing to show in viewport ${viewportId}`);
    }
    const previous = this._layoutPane(viewportId);
    const current = previous?.assignment;
    const assignment = target.assignment;
    const view = options.view ? { ...assignment.view, ...options.view } : assignment.view;

    if (
      options.view?.initialViewReference &&
      this._followFinding(inputs, target, options.collectionId)
    ) {
      target.assignment = { ...target.assignment, view };
      return;
    }
    if (
      current?.source === displaySetId &&
      current.opened &&
      this.getOpenRole(current.opened) === 'collection'
    ) {
      if (previous.reviewId) {
        this.reviews.finish(previous.reviewId, 'ended');
        for (const pane of this.getLayoutState().viewports.values()) {
          if (pane.reviewId !== previous.reviewId || pane.viewportId === viewportId) {
            continue;
          }
          const linked = inputs.find(input => input.viewportId === pane.viewportId);
          if (!linked) {
            inputs.push(this._inputEnding(pane));
          } else if (linked.assignment?.opened === current.opened) {
            linked.assignment = this.reviews.end(linked.assignment, pane);
          }
        }
      }
      target.assignment = { ...this.reviews.end(assignment, previous), view };
      return;
    }

    target.assignment = {
      ...assignment,
      opened: displaySetId !== assignment.source ? displaySetId : undefined,
      view,
    };
  }

  private _applyToTarget(
    inputs: PaneInput[],
    viewportId: string,
    update: (assignment: PaneAssignment) => PaneAssignment
  ) {
    const input = inputs.find(it => it.viewportId === viewportId);
    if (!input?.assignment) {
      throw new OpenRejection('NO_SOURCE', `Nothing to show in viewport ${viewportId}`);
    }
    input.assignment = update(input.assignment);
  }

  private _assignmentsOf(inputs: PaneInput[]): PaneAssignment[] {
    return inputs.map(input => this._layoutPane(input.viewportId)?.assignment).filter(Boolean);
  }

  private _recomputeSharing() {
    const inputs = Array.from(this.getLayoutState().viewports.values())
      .filter(pane => pane.assignment)
      .map(pane => this._inputForPane(pane));
    this._commit(inputs, { keepRequests: true, onlyIfChanged: true });
    this._syncLoads();
    this._refreshPaneLoadStates();
  }

  /**
   * The stored collection that a working copy takes the place of where a pane
   * opened `displaySetId`: the one that it was made from, or a version that it
   * was saved as. Undefined for every other display set.
   */
  private _originalOf(copy: GridShare | undefined, displaySetId: string): string | undefined {
    if (!copy?.replaces || !displaySetId) {
      return undefined;
    }
    if (copy.displaySetId === displaySetId) {
      return copy.replaces;
    }
    const displaySet = copy.isCopyOf && this._getDisplaySet(displaySetId);
    return displaySet && copy.isCopyOf(displaySet) ? displaySetId : undefined;
  }

  /**
   * Whether a pane itself shows stored findings that a working copy takes the
   * place of: the ones that it opened last, or others under them. Such a pane
   * stays independent of readers editing the copy in other panes.
   */
  private _showsOriginalOf(copy: GridShare, { opened, display }: PaneAssignment): boolean {
    const collections = display?.collections ?? {};
    return [opened, ...Object.keys(collections)].some(id => {
      const original = this._originalOf(copy, id);
      return !!original && collections[original] !== 'hide';
    });
  }

  /** The shared collections that apply to an assignment, and their access. */
  private _sharedCollectionsFor(
    assignment: PaneAssignment
  ): Record<string, Exclude<CollectionAccess, 'hide'>> {
    const shared: Record<string, Exclude<CollectionAccess, 'hide'>> = {};
    if (!this.shares.size) {
      return shared;
    }
    const candidates = getAssignmentDisplaySetIds(assignment);
    const copies: GridShare[] = [];
    const stored: GridShare[] = [];
    for (const share of this.shares.values()) {
      if (
        assignment.display?.collections?.[share.collectionId] !== 'edit' &&
        this._showsOriginalOf(share, assignment)
      ) {
        continue;
      }
      const applies = candidates.some(
        id =>
          share.displaySetId === id ||
          this.isEligible(share.displaySetId, id, share.sourceDisplaySetIds, { shared: true })
      );
      if (applies) {
        shared[share.collectionId] = share.access;
        if (!share.replaces) {
          stored.push(share);
        } else if (assignment.display?.collections?.[share.collectionId] !== 'hide') {
          copies.push(share);
        }
      }
    }
    // Explicit collection choices still win in withSharedCollections.
    for (const copy of copies) {
      delete shared[copy.replaces];
      if (!copy.isCopyOf) {
        continue;
      }
      // A view-only pane can have kept another version that the copy was saved as.
      for (const { collectionId, displaySetId } of stored) {
        if (this._originalOf(copy, displaySetId) === collectionId) {
          delete shared[collectionId];
        }
      }
    }
    return shared;
  }

  // ---------------------------------------------------------------------------
  // Sources of collections and layers

  /** The display sets that a display set references, from the catalog. */
  private async _resolveReferences(displaySetId: string): Promise<string[]> {
    return unique(
      await this.servicesManager.services.displaySetService.resolveReferences(displaySetId)
    );
  }

  /**
   * The source of a collection or a layer that opens in a pane: the source
   * that the options give, else the source of the pane when it is eligible,
   * else the one display set that it references.
   */
  private async _chooseSource(
    viewportId: string,
    displaySetId: string,
    options: RequestOptions,
    isCurrent: () => boolean
  ): Promise<{ source: string; references: string[] } | OpenResult> {
    this._setPanePhase(viewportId, { status: 'resolving', displaySetId });
    const ids = options.layout?.displaySetIds ?? [displaySetId];
    const referencesById = await Promise.all(ids.map(id => this._resolveReferences(id)));
    if (!isCurrent()) {
      return { status: 'aborted' };
    }
    const [references] = referencesById;
    const eligible = (source: string) =>
      ids.every((id, index) => this.isEligible(id, source, referencesById[index]));
    if (options.source) {
      if (!eligible(options.source)) {
        return {
          status: 'rejected',
          code: 'NOT_ELIGIBLE',
          reason: 'The requested findings cannot be shown on this source',
        };
      }
      return { source: options.source, references };
    }

    const currentSource = this._layoutPane(viewportId)?.assignment?.source;
    // Opening a finding follows its actual evidence. Another reconstruction
    // in the same frame may show the finding as an overlay, but must not
    // silently replace the referenced images when opening from a thumbnail.
    const candidates = (referencesById.find(refs => refs.length) ?? []).filter(eligible);
    if (
      currentSource &&
      (candidates.includes(currentSource) || (!references.length && eligible(currentSource)))
    ) {
      return { source: currentSource, references };
    }
    if (candidates.length === 1) {
      return { source: candidates[0], references };
    }
    if (!candidates.length) {
      return {
        status: 'rejected',
        code: 'NO_SOURCE',
        reason: 'No compatible source is available for the requested findings',
      };
    }
    return { status: 'ambiguous', candidates };
  }

  // ---------------------------------------------------------------------------
  // Requests and load states

  private _beginRequest(
    viewportId: string,
    displaySetId: string,
    options: RequestOptions
  ): PaneRequest {
    let end: () => void;
    const ended = new Promise<void>(resolve => {
      end = resolve;
    });
    const request: PaneRequest = {
      id: ++this.requestCounter,
      displaySetId,
      options,
      retry: () => this._open(viewportId, displaySetId, options),
      ended,
      end,
    };
    this._dropRequest(viewportId);
    this.paneRequests.set(viewportId, request);
    this._refreshPaneLoadStates();
    return request;
  }

  /** Ends the open of a pane, and its phase. */
  private _dropRequest(viewportId: string) {
    const request = this.paneRequests.get(viewportId);
    this.paneRequests.delete(viewportId);
    this.panePhases.delete(viewportId);
    request?.end();
  }

  private _dropAllRequests() {
    Array.from(this.paneRequests.keys()).forEach(viewportId => this._dropRequest(viewportId));
    this.panePhases.clear();
    this.hiddenByPosition.clear();
    this.pendingLayout = undefined;
    this.oneUpLayout = undefined;
    this.hiddenLayoutReady = undefined;
  }

  private _finishRequest(
    viewportId: string,
    requestId: number,
    result: OpenResult,
    keepForRetry = false
  ): OpenResult {
    if (this.paneRequests.get(viewportId)?.id === requestId) {
      if (keepForRetry) {
        this.panePhases.delete(viewportId);
      } else {
        this._dropRequest(viewportId);
      }
      this._refreshPaneLoadStates();
    }
    return result;
  }

  private _setPanePhase(viewportId: string, phase: PanePhase) {
    this.panePhases.set(viewportId, phase);
    this._refreshPaneLoadStates();
  }

  private _clearPanePhase(viewportId: string) {
    if (this.panePhases.delete(viewportId)) {
      this._refreshPaneLoadStates();
    }
  }

  /**
   * The display sets of the pane that are not loaded: its layers, the
   * collection that it opened, and the collections that it names itself. A
   * share only needs a load while a pane actually uses it.
   */
  private _paneLoadIds(pane: GridViewport): string[] {
    const assignment = pane.assignment;
    if (!assignment) {
      return [];
    }
    // The source loads in its host; an entry for it only sets its appearance.
    const ids = (assignment.layers || [])
      .map(layer => layer.displaySetId)
      .filter(id => id !== assignment.source);
    if (assignment.opened && this.getOpenRole(assignment.opened) === 'collection') {
      ids.push(assignment.opened);
    }
    for (const [collectionId, access] of Object.entries(assignment.display?.collections || {})) {
      if (access === 'hide') {
        continue;
      }
      const id = this.shares.get(collectionId)?.displaySetId ?? collectionId;
      if (this._getDisplaySet(id) && this.getOpenRole(id) === 'collection') {
        ids.push(id);
      }
    }
    return unique(ids).filter(id => !this.loads.isReady(id));
  }

  private _refreshPaneLoadStates() {
    const next = new Map<string, PaneLoadState>();
    for (const pane of this.state.viewports.values()) {
      const { viewportId } = pane;
      const status =
        this.panePhases.get(viewportId) ?? this.loads.statusFor(this._paneLoadIds(pane));
      if (status) {
        next.set(viewportId, { viewportId, ...status });
      }
    }

    const viewportIds = new Set([...this.paneLoadStates.keys(), ...next.keys()]);
    const previous = this.paneLoadStates;
    const changed: string[] = [];
    for (const viewportId of viewportIds) {
      const before = previous.get(viewportId);
      const after = next.get(viewportId);
      if (isEqual(before, after)) {
        // The same object for the same state, for `useSyncExternalStore`.
        if (before) {
          next.set(viewportId, before);
        }
      } else {
        changed.push(viewportId);
      }
    }
    this.paneLoadStates = next;
    changed.forEach(viewportId => {
      this._broadcastEvent(this.EVENTS.PANE_LOAD_STATE_CHANGED, {
        viewportId,
        loadState: next.get(viewportId),
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Loads

  private _syncLoads() {
    const needed = new Set<string>();
    for (const pane of this.getLayoutState().viewports.values()) {
      for (const id of this._paneLoadIds(pane)) {
        needed.add(id);
      }
    }
    this.loads.reconcile(needed);
  }

  private _remountPanes(displaySetId: string) {
    const inputs = Array.from(this.getLayoutState().viewports.values())
      .filter(
        pane =>
          pane.assignment?.layers?.some(layer => layer.displaySetId === displaySetId) &&
          !pane.displaySetInstanceUIDs.includes(displaySetId)
      )
      .map(pane => this._inputForPane(pane));
    if (inputs.length) {
      this._commit(inputs, { keepRequests: true, onlyIfChanged: true });
    }
  }

  // ---------------------------------------------------------------------------
  // Utilities

  private _getDisplaySet(displaySetId: string): AppTypes.DisplaySet | undefined {
    if (typeof displaySetId !== 'string' || !displaySetId) {
      return undefined;
    }
    return this.servicesManager?.services?.displaySetService?.getDisplaySetByUID(displaySetId);
  }

  private _getHandlerName(displaySet: AppTypes.DisplaySet): string | undefined {
    const handler = (displaySet as { handler?: unknown }).handler;
    if (typeof handler === 'string') {
      return handler;
    }
    const handlerId = (displaySet as { SOPClassHandlerId?: string }).SOPClassHandlerId;
    if (!handlerId) {
      return undefined;
    }
    const extensionManager =
      this.servicesManager?.services?.displaySetService?.extensionManager ?? this.extensionManager;
    try {
      const entry = extensionManager?.getModuleEntry?.(handlerId) as
        | { handlerNames?: string[] }
        | undefined;
      return entry?.handlerNames?.[0];
    } catch {
      return undefined;
    }
  }

  private _getCustomization(id: string): unknown {
    const customizationService = this.servicesManager?.services?.customizationService;
    try {
      return customizationService?.getCustomization?.(id);
    } catch {
      return undefined;
    }
  }
}

export default ViewportGridService;
