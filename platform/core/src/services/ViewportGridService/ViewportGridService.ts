import i18n from 'i18next';
import isEqual from 'lodash.isequal';
import { canReferenceDisplaySet } from '../DisplaySetService/displaySetReferences';

import { PubSubService } from '../_shared/pubSubServiceInterface';
import uuidv4 from '../../utils/uuidv4';
import type {
  CollectionAccess,
  CollectionShare,
  EditTarget,
  GridViewport,
  GridViewportOptions,
  GridViewports,
  OpenOptions,
  OpenResult,
  PaneAssignment,
  PaneBeforeReview,
  PaneDisplay,
  PaneLayer,
  PaneLoadState,
  PaneReview,
  PaneView,
  UpdateOptions,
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
  withLoadedAccess,
  withSharedCollections,
  withoutPaneContent,
} from './paneAssignments';
import PaneReviews, { showsCollection } from './PaneReviews';
import PaneLoads, { isRowReady, type LoadOutcome } from './PaneLoads';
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
  /** The pane still waits for the source of what its layout lists. */
  waits?: boolean;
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
  /**
   * Set once it is loaded into the viewer, to tell the layouts saved before from
   * the ones saved since. Unset while an open shares what it shows.
   */
  loaded?: number;
  /** It is loaded and its data was there. If that is gone since, it does not load by itself. */
  ready?: boolean;
  /** Where its edits go, in a pane that opens it again too. */
  target?: EditTarget;
  /** Its row, which can leave the catalog before the edits do. */
  row?: AppTypes.DisplaySet;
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

/** The English text is the key of a translation, and what shows without one. */
function translate(text: string): string {
  return i18n.t(`Messages:${text}`) || text;
}

function rejected(code: string, reason: string): OpenResult {
  return { status: 'rejected', code, reason: translate(reason) };
}

/** Whether a pane shows a display set over its source. */
function showsOver(assignment: PaneAssignment | undefined, id: string): boolean {
  return (
    showsCollection(assignment, id) ||
    !!assignment?.layers?.some(layer => layer.displaySetId === id && id !== assignment.source)
  );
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
    display: explicitDisplayOf(display, display, sharedCollectionIds, opened),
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
 * `open` and `update` - which gives each pane a {@link PaneAssignment}, applies
 * the shared collections to it, and mounts the layers that are loaded.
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
    /** The load state of a viewport changed: `{ viewportId, loadState }`, `loadState` undefined when done. */
    LOAD_STATE_CHANGED: 'event::loadStateChanged',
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
  private readonly reviews = new PaneReviews(id => !!this.shares.get(id)?.loaded);
  private unsubscribeFromCatalog?: () => void;
  // Remember when an assignment or pending open was created. An ID may
  // return after removal, but an old layout must never display its new owner.
  // It also must not lock again what was loaded since.
  // No saved layout or display set is retained by this history.
  private contentVersion = 0;
  private savedAt = new WeakMap<object, number>();
  private removedAt = new Map<string, number>();
  private readonly loads = new PaneLoads(
    () => this.servicesManager?.services?.displaySetService,
    () => this._refreshPaneLoadStates(),
    (id, loaded) => {
      if (loaded) {
        const share = this.shares.get(id);
        if (share?.loaded) {
          share.ready = true;
        }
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

  /**
   * What a viewport shows now: the series that it draws (`source`), the `layers`
   * over it, its `view` and `display` settings, and the SEG, RTSTRUCT or SR that
   * is open on top (`opened`). Undefined for an empty viewport.
   */
  public get(viewportId: string): PaneAssignment | undefined {
    return this.state.viewports.get(viewportId)?.assignment;
  }

  public getActiveViewportId(): string | null {
    return this.state.activeViewportId;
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
   * Sets how the grid reads where the reader is in a viewport. The grid holds no
   * live view. With it, `close` returns to the slice that a SEG, RTSTRUCT or SR
   * was opened from.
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
    const displaySet = this._findRow(displaySetId);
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
   * Opening a report still chooses the images that it names.
   */
  public isEligible(
    displaySetId: string,
    sourceDisplaySetId: string,
    references: string[] = [],
    { shared = false } = {}
  ): boolean {
    const displaySet = this._findRow(displaySetId);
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
  // Opening and changing

  /**
   * Shows a display set in a viewport.
   *
   * - A series shows in the viewport, with the `layers` that the options give,
   *   such as a PET over a CT. In a hanging protocol layout, the other viewports
   *   that show the same display set selector take the series too, each with its
   *   own options (an MPR).
   * - A SEG, an RTSTRUCT or a measurement SR shows on the images that it
   *   references. It is read-only, the viewport edits nothing while it is open,
   *   and it loads its data in the background. It belongs to this viewport alone,
   *   unless `share: 'compatible'` shows it wherever it fits. `get(viewportId)`
   *   names it as `opened`. `close` returns the viewport to what it showed before,
   *   and the `loadOpened` command loads it into the viewer.
   * - One that is loaded already just shows, with its edits. It is not read again,
   *   not locked again, and not `opened`.
   * - A parametric map draws over the images that it references, as a layer.
   *
   * The images are the ones of the viewport when they fit, else the one series
   * that the object references. With more than one, the grid does not choose: the
   * result is `ambiguous`, the viewport asks, and `chooseSource` answers.
   *
   * When the grid cannot show it, it tells the user why. A failed load shows in
   * the viewport. The result says both, so a caller has nothing to report.
   *
   * @returns once the display set shows and its data loaded, or the open failed
   */
  public open(
    viewportId: string,
    displaySetId: string,
    options: OpenOptions = {}
  ): Promise<OpenResult> {
    return this._tellRejection(this._open(viewportId, displaySetId, options));
  }

  private async _tellRejection(opening: Promise<OpenResult>): Promise<OpenResult> {
    const result = await opening;
    if (result.status === 'rejected') {
      this.servicesManager?.services?.uiNotificationService?.show({
        title: translate('Cannot open in this viewport'),
        message: result.reason,
        type: 'error',
        duration: 3000,
      });
    }
    return result;
  }

  private async _open(
    viewportId: string,
    displaySetId: string,
    options: RequestOptions
  ): Promise<OpenResult> {
    if (!this.state.viewports.has(viewportId)) {
      return viewportId
        ? rejected('NO_VIEWPORT', 'This viewport is no longer in the layout.')
        : rejected('NO_VIEWPORT', 'Select a viewport first.');
    }
    // A stored revision can point back to a live import, even when opened
    // through a choice of source or a retry.
    const existing = !options.layout && this._getDisplaySet(displaySetId)?.resolveOpen?.();
    if (typeof existing === 'string') {
      displaySetId = existing;
    }
    const loaded = this.shares.get(displaySetId);
    if (loaded?.ready && !this._hasData(loaded)) {
      // It was deleted without a word to the grid. Its row opens as stored.
      this._removeContent([displaySetId]);
    }
    if (!this._findRow(displaySetId)) {
      return rejected('NO_DISPLAY_SET', 'This series is no longer in the study.');
    }

    // Validate a protocol drop before superseding an outstanding series choice.
    const role = this.getOpenRole(displaySetId);
    let sourceInputs: PaneInput[];
    if (role === 'source') {
      try {
        this._checkLayers(displaySetId, options.layers);
        sourceInputs = this._inputsForSource(viewportId, displaySetId);
      } catch (error) {
        if (error instanceof OpenRejection) {
          return rejected(error.code, error.message);
        }
        throw error;
      }
    }
    // An open is a request to load again.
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
          viewports: this._assignmentsOf(inputs),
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
      this._checkLayers(source, options.layers);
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
      const target = inputs.find(input => input.viewportId === viewportId);
      if (!target?.assignment) {
        throw new OpenRejection('NO_SOURCE', 'There is nothing to show in this viewport.');
      }
      if (options.layers) {
        target.assignment = { ...target.assignment, layers: options.layers };
      }

      // A segmentation drawn in this viewer already belongs to the default
      // collection. Resolve its source as usual but never decode a second mask.
      const local = typeof existing === 'object' ? existing.segmentationId : undefined;
      // The state of the pane that this open is the first to change.
      let returnsTo: PaneBeforeReview | undefined;
      if (role === 'collection') {
        const sourceDisplaySetIds = unique([source, ...references]);
        if (local || this.shares.get(displaySetId)?.loaded) {
          this._showLoaded(inputs, target, displaySetId, sourceDisplaySetIds, options.add, local);
        } else {
          returnsTo = this._openCollection(
            inputs,
            target,
            { request: request.id, displaySetId, sourceDisplaySetIds },
            options
          );
        }
      } else {
        const sameSource = options.layout || options.layers || source === currentSource;
        target.assignment = {
          ...target.assignment,
          layers: [
            ...((sameSource && target.assignment.layers) || []).filter(
              layer => layer.displaySetId !== displaySetId
            ),
            { displaySetId, appearance: options.appearance },
          ],
        };
      }
      if (options.view) {
        target.assignment.view = { ...target.assignment.view, ...options.view };
      }
      this._clearPanePhase(viewportId);
      this._commitReview(inputs, viewportId, request.id);
      if (role === 'collection') {
        // A share applies to the other panes too.
        this._recomputeSharing();
      }

      const outcome =
        local || this.shares.get(displaySetId)?.ready
          ? 'loaded'
          : await Promise.race([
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
          sourceDisplaySet && this._findRow(displaySetId)?.getInitialView?.(sourceDisplaySet);
        const pane = this._layoutPane(viewportId);
        // A source image index is meaningful in acquisition order. Reformat
        // layouts have their own center, axis and number of slices.
        const orientation = pane?.assignment?.view?.orientation;
        const canPosition =
          initial?.initialImageIdIndex === undefined ||
          ((!orientation || orientation === 'acquisition') &&
            pane?.viewportOptions?.viewportType !== 'volume3d');
        if (initial && canPosition && pane?.assignment?.source === source) {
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
        viewports: this._assignmentsOf(inputs),
      });
    } catch (error) {
      if (!isCurrent()) {
        return { status: 'aborted' };
      }
      if (error instanceof OpenRejection) {
        return this._finishRequest(viewportId, request.id, rejected(error.code, error.message));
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
   * Opens findings read-only on the images that `inputs` give the panes.
   *
   * @returns what closing them returns to, when the pane keeps its images
   */
  private _openCollection(
    inputs: PaneInput[],
    target: PaneInput,
    opened: Pick<PaneReview, 'request' | 'displaySetId' | 'sourceDisplaySetIds'>,
    { access = 'view', share, add, editing, view, layout }: RequestOptions
  ): PaneBeforeReview | undefined {
    const { viewportId } = target;
    const { displaySetId, sourceDisplaySetIds } = opened;
    const previous = this._layoutPane(viewportId);
    const sameSource = previous?.assignment?.source === target.assignment.source;
    let returnsTo: PaneBeforeReview | undefined;
    if (share === 'compatible') {
      this.shares.set(displaySetId, {
        collectionId: displaySetId,
        displaySetId,
        sourceDisplaySetIds,
        access,
      });
    }
    const continues =
      view?.initialViewReference &&
      !layout &&
      access === 'view' &&
      !editing &&
      previous?.assignment?.opened === displaySetId &&
      previous.assignment.display?.editing === false &&
      this._followFinding(inputs, target, displaySetId);
    if (!continues) {
      if (sameSource && !add && this.reviews.isReplaced(previous)) {
        target.assignment = this.reviews.end(target.assignment, previous);
      }
      target.reviewId = this.reviews.start(previous, opened, add);
      const before = target.reviewId.before.get(viewportId);
      if (before?.pane === previous && sameSource) {
        returnsTo = before;
        returnsTo.view = this.readView?.(viewportId, target.assignment.source);
      }
    }
    target.assignment = this.reviews.open(
      target.assignment,
      displaySetId,
      access,
      editing ?? (add ? target.assignment.display?.editing : false)
    );
    return returnsTo;
  }

  /**
   * Shows a loaded object in a pane that opens its row again: the same one, with
   * its edits. It takes the place of what the pane has open, and the pane edits
   * it, as the pane that loaded it does. With `add` it only shows.
   */
  private _showLoaded(
    inputs: PaneInput[],
    target: PaneInput,
    displaySetId: string,
    sourceDisplaySetIds: string[],
    add: boolean | undefined,
    local?: string
  ): void {
    const share = this.shares.get(displaySetId);
    if (share) {
      share.sourceDisplaySetIds = unique([...share.sourceDisplaySetIds, ...sourceDisplaySetIds]);
    }
    const previous = this._layoutPane(target.viewportId);
    const locked = this.reviews.isLocked(previous);
    if (
      !add &&
      previous?.assignment?.source === target.assignment.source &&
      this.reviews.isReplaced(previous)
    ) {
      target.assignment = this.reviews.end(target.assignment, previous);
    }
    for (const input of inputs) {
      if (input !== target) {
        // The planes that edit it too go with this one.
        this._moveFindings(input, displaySetId);
      }
    }
    const editTarget = local ? { activeSegmentationId: local } : share?.target;
    const display = target.assignment.display;
    const { [displaySetId]: _hidden, ...collections } = display?.collections ?? {};
    if (local && collections.default === 'hide') {
      collections.default = locked ? 'view' : 'edit';
    }
    const scope = display?.scope;
    const excluded = local && scope?.exclude?.some(item => item.segmentationId === local);
    target.assignment = {
      ...target.assignment,
      display: {
        ...display,
        collections,
        ...(excluded && {
          scope: { ...scope, exclude: scope.exclude.filter(item => item.segmentationId !== local) },
        }),
        ...(locked ? { editing: false } : !add && editTarget && { ...editTarget, editing: true }),
      },
    };
  }

  /**
   * Changes how a viewport shows what it shows: only the fields that are named.
   * `view` and `display` merge by key, and a key set to `undefined` is cleared.
   * `layers` and `syncGroups` are whole lists. It never changes the series, which
   * is what `open` is for, and an empty viewport takes only `syncGroups`.
   *
   * An `open` that is still running in the viewport goes on, unless the change
   * takes out of the viewport what it loads.
   *
   * @example
   * grid.update(viewportId, { view: { orientation: 'sagittal' } });
   */
  public update(viewportId: string, { view, layers, display, syncGroups }: UpdateOptions): void {
    const pane = this._layoutPane(viewportId);
    if (!pane) {
      console.warn(`ViewportGridService.update: no viewport ${viewportId} in the grid`);
      return;
    }
    const input = { ...this._inputForPane(pane), waits: !pane.assignment };
    if (syncGroups) {
      input.viewportOptions = { ...input.viewportOptions, syncGroups };
    }
    if (pane.assignment) {
      input.assignment = {
        ...pane.assignment,
        ...(view && { view: { ...pane.assignment.view, ...view } }),
        ...(layers && { layers }),
        ...(display && { display: { ...pane.assignment.display, ...display } }),
      };
      if (view && 'orientation' in view) {
        // A pane without an orientation of its own takes the one of its layout.
        input.viewportOptions = { ...input.viewportOptions, orientation: view.orientation };
      }
    }
    this._change(pane, input);
  }

  /** Commits a change of what a pane shows over its source. */
  private _change(pane: GridViewport, input: PaneInput): void {
    const { viewportId } = pane;
    const loading = this.paneRequests.get(viewportId)?.displaySetId;
    this._commit([input], { keepRequests: true, onlyIfChanged: true });
    if (
      showsOver(pane.assignment, loading) &&
      !showsOver(this._layoutPane(viewportId)?.assignment, loading)
    ) {
      this._dropRequest(viewportId);
      this._refreshPaneLoadStates();
    }
  }

  /**
   * Sets the access of a collection in one viewport, over its sharing: `hide`
   * keeps a shared collection out of the viewport, and undefined lets the sharing
   * decide again. Hiding what is open in the viewport closes it there, on the
   * images that it is on.
   */
  public setCollectionAccess(
    viewportId: string,
    collectionId: string,
    access: CollectionAccess | undefined
  ): void {
    const pane = this._layoutPane(viewportId);
    if (!pane?.assignment) {
      return;
    }
    const { assignment, sharedCollectionIds } = pane;
    const explicit = explicitDisplayOf(
      assignment.display,
      assignment.display,
      sharedCollectionIds,
      assignment.opened
    );
    const { [collectionId]: _former, ...collections } = explicit?.collections ?? {};
    const display: PaneDisplay = { ...explicit, collections };
    if (access !== undefined) {
      collections[collectionId] = access;
    }
    if (!Object.keys(collections).length) {
      delete display.collections;
    }
    if (access === 'hide') {
      for (const target of ['drawTo', 'activeSegmentationId'] as const) {
        if (display[target] === collectionId) {
          delete display[target];
        }
      }
    }
    this._change(pane, {
      ...this._inputForPane(pane),
      assignment: { ...assignment, display },
      // The display is the caller's part already.
      displayOrigin: { ...pane, sharedCollectionIds: [] },
    });
  }

  /**
   * Whether a viewport is view-only by itself: its display has `editing: false`,
   * and not just for what is open in it. Loading that, closing it and restoring a
   * layout keep the viewport view-only.
   */
  public isLocked(viewportId: string): boolean {
    return this.reviews.isLocked(this._layoutPane(viewportId));
  }

  /**
   * Closes the SEG, RTSTRUCT or SR that is open in a viewport (`opened`). The
   * viewport shows again what it showed before, where the reader left it: its
   * series, its layers and its collections. The viewports that a protocol moved to
   * the same images return with it, unless the reader has changed them since, and
   * the other planes that show the same open close too. No other viewport changes.
   *
   * A viewport that has nothing to return to keeps the images: it was empty,
   * another layout made it, or its series left the study. What was added over
   * something else leaves that open. A load that has not finished stops when no
   * other viewport needs it, and never opens the object again.
   *
   * It does nothing when nothing is open. A loaded object is not open: delete it to
   * open its row as stored.
   *
   * @returns whether something was open
   */
  public close(viewportId: string): boolean {
    const pane = this._layoutPane(viewportId);
    if (!pane?.assignment?.opened) {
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
    if (review && !below && !this.reviews.keepsImages(pane)) {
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

  /** The panes that show the same review, hidden ones included. */
  private _projectionsOf(pane: GridViewport): GridViewport[] {
    return Array.from(this.getLayoutState().viewports.values()).filter(
      other =>
        other.viewportId === pane.viewportId || (pane.reviewId && other.reviewId === pane.reviewId)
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
    const before = this.reviews.keepsImages(pane)
      ? undefined
      : pane.reviewId?.before.get(pane.viewportId);
    // Another protocol can use the id of the pane for another kind of viewport.
    const fits =
      !this.state.isHangingProtocolLayout ||
      before?.pane.viewportOptions.viewportType === pane.viewportOptions.viewportType;
    return (
      (before && fits && this._inputReturning(before, pane.viewportOptions)) ||
      this._inputEnding(pane)
    );
  }

  /** The input that brings a pane back. Undefined when its source left the study. */
  private _inputReturning(
    before: PaneBeforeReview,
    currentOptions: GridViewportOptions
  ): PaneInput | undefined {
    const { pane } = before;
    const { input } = this._inputFromLayoutResult(pane, pane.viewportId, this.state);
    let { assignment } = input;
    if (!assignment) {
      return undefined;
    }
    if (before.reviewed) {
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
  private _withoutShare(input: PaneInput, { assignment: { opened } }: GridViewport): PaneInput {
    const { assignment } = input;
    if (
      !this.shares.has(opened) ||
      showsCollection(assignment, opened) ||
      !this._sharedCollectionsFor(assignment)[opened]
    ) {
      return input;
    }
    const collections: PaneDisplay['collections'] = {
      ...assignment.display?.collections,
      [opened]: 'hide',
    };
    return {
      ...input,
      assignment: { ...assignment, display: { ...assignment.display, collections } },
    };
  }

  // ---------------------------------------------------------------------------
  // What is loaded into the viewer

  /**
   * Loads what a viewport shows read-only into the viewer. It is not `opened` any
   * more, in any viewport and in any layout that comes back, and it shows in every
   * viewport whose images it fits, now and later. The viewport keeps its images,
   * and can be edited again unless it is view-only by itself.
   *
   * It is the same object, under the same id. The caller unlocks its data. The
   * edit target goes to this viewport and to the planes that show the same open,
   * and a segmentation also to the viewports beside it that show the same images
   * and edit nothing else. View-only viewports keep their lock.
   *
   * @internal The `loadOpened` command loads a SEG, an RTSTRUCT or an SR.
   * @param options.access - `view` by default. What can be edited stays so.
   * @returns whether the viewport showed it
   */
  public keepReview(
    viewportId: string,
    displaySetId = this._layoutPane(viewportId)?.assignment?.opened,
    {
      access = 'view',
      drawTo,
      activeSegmentationId,
    }: { access?: CollectionShare['access'] } & EditTarget = {}
  ): boolean {
    const pane = this._layoutPane(viewportId);
    const row = this._findRow(displaySetId);
    if (!row || !showsCollection(pane?.assignment, displaySetId)) {
      return false;
    }
    const review = this.reviews.find(pane, displaySetId);
    const former = this.shares.get(displaySetId);
    const target =
      drawTo || activeSegmentationId
        ? { ...(drawTo && { drawTo }), ...(activeSegmentationId && { activeSegmentationId }) }
        : undefined;
    const granted = former?.loaded && former.access === 'edit' ? 'edit' : access;
    this.shares.set(displaySetId, {
      ...former,
      collectionId: displaySetId,
      displaySetId,
      sourceDisplaySetIds: unique([
        pane.assignment.source,
        ...(review?.sourceDisplaySetIds ?? []),
        ...(former?.sourceDisplaySetIds ?? []),
      ]),
      access: granted,
      loaded: ++this.contentVersion,
      ready: isRowReady(row),
      row,
      ...(target && { target }),
    });
    this.reviews.finish(review, target ?? 'ended');

    const edits = (other: GridViewport) =>
      target &&
      !this.reviews.isLocked(other) &&
      other.assignment.display?.collections?.[displaySetId] !== 'hide' &&
      (other.viewportId === viewportId ||
        (review && other.reviewId === pane.reviewId) ||
        (activeSegmentationId && this._canEditToo(other, pane, displaySetId)));
    const inputs = this._panesWithSource().map(other => {
      const input = this._inputForPane(other);
      const { display } = other.assignment;
      input.assignment = {
        ...other.assignment,
        display: {
          ...withLoadedAccess(display, id => (id === displaySetId ? granted : undefined)),
          ...(edits(other) && { ...target, editing: true }),
        },
      };
      return input;
    });
    this._commit(inputs, { keepRequests: true, onlyIfChanged: true });
    return true;
  }

  /** Whether a pane beside the one that loads a segmentation is free to edit it as well. */
  private _canEditToo(other: GridViewport, pane: GridViewport, displaySetId: string): boolean {
    const { source, opened, display } = other.assignment;
    return (
      source === pane.assignment.source &&
      !display?.activeSegmentationId &&
      (display?.editing !== false || opened === displaySetId)
    );
  }

  /**
   * Whether a viewport shows a SEG, an RTSTRUCT or an SR that is not loaded into the
   * viewer: it was opened there, or its layout lists it.
   *
   * @internal
   */
  public isReviewed(viewportId: string, displaySetId: string): boolean {
    const display = this._layoutPane(viewportId)?.assignment?.display;
    return (
      display?.collections?.[displaySetId] === 'view' && !this.shares.get(displaySetId)?.loaded
    );
  }

  /**
   * Forgets a collection that is deleted from the viewer, in every viewport and in
   * the layouts that come back. Opening its row afterwards starts again.
   *
   * @internal The segmentation service and the SR extension call it when they delete one.
   */
  public forgetCollection(collectionId: string): void {
    this._removeContent([collectionId]);
  }

  /** @internal */
  public isCollectionShared(collectionId: string): boolean {
    return this.shares.has(collectionId);
  }

  /** @internal */
  public getCollectionShares(): CollectionShare[] {
    return Array.from(this.shares.values()).map(
      ({ collectionId, displaySetId, sourceDisplaySetIds, access }) => ({
        collectionId,
        displaySetId,
        sourceDisplaySetIds: [...sourceDisplaySetIds],
        access,
      })
    );
  }

  /** Whether the data of a loaded object is still there. Its row can have left the catalog. */
  private _hasData(share: GridShare): boolean {
    return this.loads.isReady(share.displaySetId) || isRowReady(share.row);
  }

  /** The state of an open or a load in the viewport; undefined when there is none. */
  public getLoadState(viewportId: string): PaneLoadState | undefined {
    return this.paneLoadStates.get(viewportId);
  }

  /**
   * Chooses the source of the open of the pane that is `ambiguous`, and runs
   * it again with that source and its other options.
   */
  public async chooseSource(viewportId: string, sourceDisplaySetId: string): Promise<OpenResult> {
    const request = this.paneRequests.get(viewportId);
    if (!request || this.panePhases.get(viewportId)?.status !== 'ambiguous') {
      // A second click on a choice that was made: nothing to tell the user.
      return rejected('NO_CHOICE', 'This viewport does not ask for a series.');
    }
    return this._tellRejection(
      this._open(viewportId, request.displaySetId, {
        ...request.options,
        source: sourceDisplaySetId,
      })
    );
  }

  /** Runs the failed or ambiguous open of the pane again, or its failed loads. */
  public async retry(viewportId: string): Promise<OpenResult | void> {
    const phase = this.panePhases.get(viewportId);
    const request = this.paneRequests.get(viewportId);
    if (request && phase) {
      return this._tellRejection(request.retry());
    }
    const pane = this.state.viewports.get(viewportId);
    if (!pane) {
      return;
    }
    for (const displaySetId of this._paneLoadIds(pane)) {
      this.loads.forgetFailure(displaySetId);
    }
    if (request) {
      return this._tellRejection(request.retry());
    }
    this._syncLoads();
    this._refreshPaneLoadStates();
  }

  /**
   * Dismiss the indicated request or load in this viewport, keeping its source. A
   * SEG, RTSTRUCT or SR that did not load closes: see `close`.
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
    const share = this.shares.get(displaySetId);
    if (share) {
      // A pending open publishes its collection to compatible panes immediately.
      // Withdraw it only if no other pane chose it independently.
      if (
        !share.loaded &&
        pane.assignment.opened === displaySetId &&
        !this._hasOtherReview(viewportId, share)
      ) {
        this.shares.delete(displaySetId);
      } else {
        hidden[displaySetId] = 'hide';
      }
    }
    if (pane.assignment.opened === displaySetId && !share?.loaded && !hidden[displaySetId]) {
      this.close(viewportId);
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
   * its display sets keeps what it shows.
   *
   * @param numCols, numRows - the number of columns and rows to apply
   */
  public setLayout(options: LayoutOptions): void {
    this._setLayout(options);
  }

  /**
   * Changes the number of rows and columns. A viewport keeps what it shows at its
   * position, and one that a smaller grid hid comes back with a larger one. A new
   * viewport shows the next series that the default hanging protocol gives it, or
   * the active protocol with `isHangingProtocolLayout`.
   *
   * @param options.createViewport - fills the new viewports instead. It gets the
   *   display sets that the grid shows already
   */
  public resizeLayout({
    numRows,
    numCols,
    isHangingProtocolLayout = false,
    createViewport = this.servicesManager?.services?.hangingProtocolService?.createViewportMatcher?.(
      { useActiveProtocol: isHangingProtocolLayout }
    ),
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

  /** Take a mode-local snapshot, including cells temporarily hidden by a resize. */
  public captureLayout(): ViewportGridSnapshot {
    const grid = this.getLayoutState();
    return this.hiddenByPosition.size
      ? { ...grid, hiddenByPosition: new Map(this.hiddenByPosition) }
      : grid;
  }

  /** Reapply current sharing and reload missing layers on a saved layout. */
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
        this._removeRows(displaySetInstanceUIDs)
    );
    const added = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SETS_ADDED,
      ({ replacedDisplaySetInstanceUIDs }: { replacedDisplaySetInstanceUIDs?: string[] }) => {
        if (replacedDisplaySetInstanceUIDs?.length) {
          this._removeRows(replacedDisplaySetInstanceUIDs);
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

  /**
   * Rows left the catalog, which released them first. A loaded object can have
   * edits that are not saved: while its row says that it still has its data, it
   * stays where it shows, until `forgetCollection`.
   */
  private _removeRows(ids: string[]): void {
    this._removeContent(
      ids.filter(id => {
        const share = this.shares.get(id);
        return !(share?.loaded && isRowReady(share.row));
      })
    );
  }

  /** What a saved pane shows now: without what was removed since, and with the access of what was loaded since. */
  private _sinceSaved(saved: PaneAssignment): PaneAssignment | undefined {
    const assignment = this.removedAt.size
      ? withoutPaneContent(saved, this._removedSince(saved))
      : saved;
    const version = this.savedAt.get(saved);
    const display = withLoadedAccess(assignment?.display, id => {
      const share = this.shares.get(id);
      return share?.loaded > version ? share.access : undefined;
    });
    return assignment && { ...assignment, display };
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
      if (removed.has(collectionId)) {
        this.shares.delete(collectionId);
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
      input.assignment = withoutPaneContent(pane.assignment, removed);
    }
    return input;
  }

  public onModeExit(): void {
    this.unsubscribeFromCatalog?.();
    this.unsubscribeFromCatalog = undefined;
    this.removedAt.clear();
    this.savedAt = new WeakMap();
    this.contentVersion = 0;
    this.reset();
  }

  // ---------------------------------------------------------------------------
  // The single path

  /** Internal work follows a pane while it is hidden by one-up. */
  private _layoutPane(viewportId: string): GridViewport | undefined {
    return this.state.viewports.get(viewportId) ?? this.oneUpLayout?.viewports.get(viewportId);
  }

  private _panesWithSource(): GridViewport[] {
    return Array.from(this.getLayoutState().viewports.values()).filter(pane => pane.assignment);
  }

  /** The input that keeps the pane as it is. */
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
      getAccess: id => this._accessOf(id),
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
        const current = this._sinceSaved(created.assignment);
        const view = { ...created.assignment.view };
        if (created.isReady) {
          delete view.initialViewReference;
          delete view.initialImageIdIndex;
          delete viewportOptions.viewReference;
          delete viewportOptions.initialImageOptions;
        }
        return {
          input: {
            viewportId,
            assignment: current && { ...current, viewportId, view },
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
    const previous = origin?.assignment && this._sinceSaved(origin.assignment);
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
      getAccess: id => this._accessOf(id),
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
    let review: PaneReview | undefined;
    let sharedCollectionIds: string[] = [];
    if (input.assignment?.source) {
      const origin = input.displayOrigin ?? previous;
      const explicit = explicitDisplayOf(
        input.assignment.display,
        origin?.assignment?.display,
        origin?.sharedCollectionIds,
        input.assignment.opened
      );
      // A restored assignment or a display update cannot grant edits in a view-only pane.
      const display =
        viewportOptions.display?.editing === false ? { ...explicit, editing: false } : explicit;
      const given = normalizeAssignment({ ...input.assignment, viewportId, display });
      const sameReview =
        given.opened === origin?.assignment?.opened && given.source === origin?.assignment?.source;
      const settled = this.reviews.settle({
        viewportOptions,
        assignment: given,
        reviewId: input.reviewId ?? (sameReview ? origin.reviewId : undefined),
      });
      review = settled.review;
      const candidate = normalizeAssignment(settled.assignment);
      const access = this._sharedCollectionsFor(candidate);
      // A view-only pane shows what is loaded, without the edit that it, or the
      // pane that it continues, had. It gets that back with its own edit.
      if (this.reviews.isLocked({ viewportOptions, assignment: candidate, reviewId: review })) {
        candidate.display = this._withoutLoadedEdits(candidate.display, access);
        Object.keys(access).forEach(id => {
          access[id] = 'view';
        });
      }
      const shared = withSharedCollections(candidate.display, access);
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
    if (review) {
      pane.reviewId = review;
    }
    delete pane.sharedCollectionIds;
    if (!input.waits) {
      delete pane.pendingDisplaySetOptions;
      delete pane.pendingDisplaySetIds;
    }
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
      console.warn(`ViewportGridService: ${sourceId} does not open in ${viewportId}`, error);
      throw this._getDisplaySet(sourceId)?.unsupported
        ? new OpenRejection('UNSUPPORTED', 'This type of series cannot be displayed.')
        : new OpenRejection(
            'MISMATCH',
            'This series does not match the hanging protocol of this viewport.'
          );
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
   * against what each plane has open or draws to: one can have opened the report
   * read-only while its neighbor edits another one.
   *
   * @returns whether the findings of the pane that jumps go with it
   */
  private _followFinding(inputs: PaneInput[], target: PaneInput, collectionId?: string): boolean {
    if (!target || !this._moveFindings(target, collectionId)) {
      return false;
    }
    for (const input of inputs) {
      if (input !== target) {
        this._moveFindings(input);
      }
    }
    return true;
  }

  /** Lets the findings of one pane go with it to the source that the input gives it. */
  private _moveFindings(input: PaneInput, collectionId?: string): boolean {
    const pane = this._layoutPane(input.viewportId);
    const next = input.assignment;
    if (!pane?.assignment || !next) {
      return false;
    }
    const share = this.shares.get(pane.assignment.opened ?? pane.assignment.display?.drawTo);
    const moved = this.reviews.followFinding(
      pane,
      next,
      collectionId,
      share?.loaded ? share : undefined,
      findings => this.isEligible(findings.displaySetId, next.source, findings.sourceDisplaySetIds)
    );
    if (!moved) {
      return false;
    }
    input.assignment = this.reviews.keepVisibility(pane.assignment, moved);
    input.reviewId = pane.reviewId;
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
      throw new OpenRejection('NO_SOURCE', 'There is nothing to show in this viewport.');
    }
    const previous = this._layoutPane(viewportId);
    if (options.layers) {
      target.assignment = {
        ...target.assignment,
        source: displaySetId,
        layers: options.layers,
      };
    }
    const follows =
      options.view?.initialViewReference &&
      this._followFinding(inputs, target, options.collectionId);
    if (!follows && previous?.assignment?.opened && previous.assignment.source === displaySetId) {
      // The reader asks for the images alone.
      this.reviews.finish(previous.reviewId, 'ended');
      for (const pane of this._projectionsOf(previous)) {
        if (!inputs.some(input => input.viewportId === pane.viewportId)) {
          inputs.push(this._inputForPane(pane));
        }
      }
      target.assignment = this.reviews.end(target.assignment, previous);
    }
    if (options.view) {
      target.assignment.view = { ...target.assignment.view, ...options.view };
    }
  }

  /** The layers that a caller gives an open. A fusion without its layer is not what was asked. */
  private _checkLayers(source: string, layers: PaneLayer[] = []): void {
    for (const { displaySetId } of layers) {
      if (
        displaySetId !== source &&
        (this.getOpenRole(displaySetId) === 'collection' || !this.isEligible(displaySetId, source))
      ) {
        throw new OpenRejection('NOT_ELIGIBLE', 'A layer cannot be shown on this series.');
      }
    }
  }

  private _assignmentsOf(inputs: PaneInput[]): PaneAssignment[] {
    return inputs.map(input => this._layoutPane(input.viewportId)?.assignment).filter(Boolean);
  }

  private _recomputeSharing() {
    const inputs = this._panesWithSource().map(pane => this._inputForPane(pane));
    this._commit(inputs, { keepRequests: true, onlyIfChanged: true });
    this._syncLoads();
    this._refreshPaneLoadStates();
  }

  /** Leaves the loaded collections of a pane to their share, or to `view` where that does not apply. */
  private _withoutLoadedEdits(
    display: PaneDisplay,
    shared: Record<string, CollectionShare['access']>
  ): PaneDisplay {
    const entries = Object.entries(display.collections ?? {}).filter(
      ([id, access]) => access !== 'edit' || !(id in shared)
    );
    const collections = Object.fromEntries(
      entries.map(([id, access]) => [
        id,
        access === 'edit' && this.shares.get(id)?.loaded ? 'view' : access,
      ])
    );
    return { ...display, collections: entries.length ? collections : undefined };
  }

  /** The access of a collection that a layout lists. */
  private _accessOf(collectionId: string): CollectionShare['access'] {
    const share = this.shares.get(collectionId);
    return share?.loaded ? share.access : 'view';
  }

  /** The shared collections that apply to an assignment, and their access. */
  private _sharedCollectionsFor(
    assignment: PaneAssignment
  ): Record<string, CollectionShare['access']> {
    const shared: Record<string, CollectionShare['access']> = {};
    if (!this.shares.size) {
      return shared;
    }
    const shown = getAssignmentDisplaySetIds(assignment);
    for (const {
      collectionId,
      displaySetId,
      sourceDisplaySetIds,
      access,
    } of this.shares.values()) {
      const applies = shown.some(
        id =>
          displaySetId === id ||
          this.isEligible(displaySetId, id, sourceDisplaySetIds, { shared: true })
      );
      if (applies) {
        shared[collectionId] = access;
      }
    }
    // Explicit collection choices still win in withSharedCollections.
    return shared;
  }

  // ---------------------------------------------------------------------------
  // Sources of collections and layers

  /** The display sets that a display set references, from the catalog. */
  private async _resolveReferences(displaySetId: string): Promise<string[]> {
    if (!this._getDisplaySet(displaySetId)) {
      // Its row left the catalog while it stayed loaded.
      return this.shares.get(displaySetId)?.sourceDisplaySetIds ?? [];
    }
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
        return rejected('NOT_ELIGIBLE', 'This cannot be shown on the selected series.');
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
      return rejected(
        'NO_SOURCE',
        'This study has no compatible image series for the selected item.'
      );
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
      if (
        !this.shares.get(collectionId)?.ready &&
        this._getDisplaySet(collectionId) &&
        this.getOpenRole(collectionId) === 'collection'
      ) {
        ids.push(collectionId);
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
      this._broadcastEvent(this.EVENTS.LOAD_STATE_CHANGED, {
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

  /** The row of a display set. A loaded object can outlive its place in the catalog. */
  private _findRow(displaySetId: string): AppTypes.DisplaySet | undefined {
    return this._getDisplaySet(displaySetId) ?? this.shares.get(displaySetId)?.row;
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
