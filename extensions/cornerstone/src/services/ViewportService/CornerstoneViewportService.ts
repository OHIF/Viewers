import { vec3 } from 'gl-matrix';
import { PubSubService } from '@ohif/core';
import type { Types as OhifTypes } from '@ohif/core';
import {
  Enums,
  RenderingEngine,
  cache,
  displaySetRegistry,
  eventTarget,
  getRenderingEngine,
} from '@cornerstonejs/core';
import type { PlanarViewport, PlanarViewState, Types } from '@cornerstonejs/core';
import { utilities as csToolsUtilities } from '@cornerstonejs/tools';

import { RENDERING_ENGINE_ID } from './constants';
import { hasFailedVideo } from '../../utils/hasFailedVideo';
import { syncGroupId } from '../../utils/syncGroups';
import {
  getMissingImages,
  getVolumeLoadState,
  noteVolumeLoadEnded,
} from '../../utils/volumeLoadState';
import { applyActiveSegmentation, applyDisplayPolicy } from './displayPolicy';
import {
  capturePresentation,
  compatibleAppearance,
  readPresentation,
  structuredCopy,
  writePresentation,
  type StoredPresentation,
} from './presentation';
import {
  imageIdsOf,
  resolveViewportRequest,
  stableStringify,
  viewportTypeOf,
  type ViewportRequest,
} from './resolveViewportRequest';
import type {
  ViewportMountInput,
  ViewportCommittedContent,
  ViewportDataChangedEvent,
  ViewportDisplayPolicy,
  ViewportFamily,
  ViewportRenderState,
  ViewportRequestResult,
  ViewportRequestStatus,
  RenderStateChangedEvent,
  ViewportStatus,
} from './types';
import type { Presentations } from '../../types/Presentation';

const EVENTS = {
  /** The display sets a pane shows changed: a request committed, or another caller changed them. */
  VIEWPORT_DATA_CHANGED: 'event::cornerstoneViewportService:viewportDataChanged',
  /** A pane moved in its lifecycle: requested, committed, rendered, failed, cancelled. */
  RENDER_STATE_CHANGED: 'event::cornerstoneViewportService:renderStateChanged',
};

export const WITH_NAVIGATION = { withNavigation: true, withOrientation: false };
export const WITH_ORIENTATION = { withNavigation: true, withOrientation: true };

type PaneRequest = ViewportRequest & { requestId: number; input: ViewportMountInput };

type MountEntry = { displaySetId: string; options: Record<string, unknown> };

/**
 * One change of what a viewport instance shows: a `setDisplaySets` call of
 * the service, or a change of the image layers alone (`addDisplaySet`,
 * `removeDisplaySet`), which leaves the source and its view as they are.
 */
type Mount = {
  requestId: number;
  request: PaneRequest;
  viewport: Types.IViewport;
  /** What the viewport shows once the change commits, source first. */
  entries: MountEntry[];
  /** Rows being prepared for this mount before any binding to Cornerstone. */
  preparation?: { controller: AbortController; ids: Set<string> };
  stored?: StoredPresentation;
  /** `stored` is the live view of the pane: it wins over where the request starts. */
  carried?: boolean;
  /** A change of the layers alone: the source stayed mounted. */
  layersOnly?: boolean;
  /** DISPLAY_SETS_CHANGED showed the entries of this call. */
  committed: boolean;
  /**
   * The source that the viewport showed just before this mount committed.
   * Cornerstone keeps the view state through a mount, so the zoom, the pan,
   * the rotation and the flips the viewport has then are the reader's view
   * of that source.
   */
  replacedSource?: string;
  /** The Cornerstone calls resolved or rejected. */
  settled: boolean;
  failed: boolean;
  promise?: Promise<ViewportRequestResult>;
};

type Pane = {
  viewportId: string;
  element: HTMLDivElement | null;
  /** The id of the newest request. */
  seq: number;
  requested?: PaneRequest;
  /** The newest mount, pending or settled. */
  mount?: Mount;
  /** The last mount that committed: what the viewport shows unless another caller changed it. */
  shown?: Mount;
  committed?: ViewportCommittedContent;
  status: ViewportStatus;
  statusRequestId: number;
  error?: unknown;
  /**
   * Read when a load ends or is retried, when the cache drops an image and when the pane shows
   * something else, never on a draw.
   */
  missingImages?: ViewportRenderState['missingImages'];
  /** The Cornerstone viewport enabled for this pane, and what it was enabled for. */
  viewport?: Types.IViewport;
  family?: ViewportFamily;
  enabledKey?: string;
  enabledElement?: HTMLDivElement;
  /** What this viewport instance was configured with. */
  appliedDisplay?: ViewportDisplayPolicy;
  displayInitialized?: boolean;
  appliedGroups?: { toolGroupId: string; syncGroups: ViewportRequest['syncGroups'] };
  prefetching?: boolean;
  /** The live view of the pane that the next mount carries over, in place of the stored one. */
  carry?: StoredPresentation;
  /** Aborted by a newer request and by teardown: waits that follow a commit. */
  followUps: AbortController;
  removeListeners?: () => void;
};

/**
 * Owns the Cornerstone rendering engine of the viewer and the lifecycle of
 * each pane on it: attaching the element, applying the pane's content to
 * its live viewport, keeping the requested and the committed content apart,
 * and tearing the pane down. Cornerstone 6 decides how a planar pane draws
 * its data; this service never picks a stack or a volume.
 *
 * Requests are latest-wins per pane. A newer request supersedes an older one:
 * the older promise resolves `superseded` and nothing of it is applied after.
 * What a pane shows is read from Cornerstone's DISPLAY_SETS_CHANGED, not from
 * a resolved promise, since Cornerstone resolves a stopped mount without
 * committing it.
 *
 * A request that changes only the image layers over the source keeps the
 * view the reader has: the slice, the framing and the windows. Another
 * source opens fitted, neither rotated nor flipped, unless the pane kept a
 * view of it or the request names one: it never takes the framing the reader
 * gave the source the pane showed before. A failed or
 * stopped mount is mounted again only by `retryMount` or by a
 * request for something else, never by the same request again.
 */
class CornerstoneViewportService extends PubSubService {
  static REGISTRATION = {
    name: 'cornerstoneViewportService',
    altName: 'CornerstoneViewportService',
    create: ({
      servicesManager,
    }: OhifTypes.Extensions.ExtensionParams): CornerstoneViewportService => {
      return new CornerstoneViewportService(servicesManager);
    },
  };

  readonly servicesManager: AppTypes.ServicesManager;
  renderingEngine: Types.IRenderingEngine | null = null;

  private readonly panes = new Map<string, Pane>();
  private resizeFrame: number | null = null;
  private catalogSubscription: { unsubscribe: () => void } | null = null;

  constructor(servicesManager: AppTypes.ServicesManager) {
    super(EVENTS);
    this.servicesManager = servicesManager;
  }

  // ==================================================================
  // Rendering engine
  // ==================================================================

  /** The viewer's rendering engine, made on first use. */
  public getRenderingEngine(): Types.IRenderingEngine {
    const existing = getRenderingEngine(RENDERING_ENGINE_ID);

    if (existing && !existing.hasBeenDestroyed) {
      this.renderingEngine = existing;
      return existing;
    }

    this.renderingEngine = new RenderingEngine(RENDERING_ENGINE_ID);
    return this.renderingEngine;
  }

  /**
   * Takes the new size of the pane elements. Calls in one frame resize once.
   * Cornerstone keeps the view of each pane through a resize. A viewer that is
   * hidden (every pane 0 x 0) is not resized: a draw at size 0 would break it.
   */
  public resize(options: { immediate?: boolean } = {}): void {
    if (options.immediate || typeof requestAnimationFrame !== 'function') {
      this.performResize();
      return;
    }

    if (this.resizeFrame !== null) {
      return;
    }

    this.resizeFrame = requestAnimationFrame(() => {
      this.resizeFrame = null;
      this.performResize();
    });
  }

  /** Tears every pane down and destroys the rendering engine. */
  public onModeExit(): void {
    this.destroy();
  }

  /**
   * Ends the session of the panes: nothing of their presentation is kept. The
   * mode exit clears the presentation stores before the services exit, and a
   * pane torn down here must not write them again for the next session.
   */
  public destroy(): void {
    for (const viewportId of [...this.panes.keys()]) {
      this.teardown(viewportId, false);
    }

    if (this.resizeFrame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.resizeFrame);
    }
    this.resizeFrame = null;
    this.catalogSubscription?.unsubscribe();
    this.catalogSubscription = null;
    this.imageListeners.forEach(([event, listener]) =>
      eventTarget.removeEventListener(event, listener)
    );

    try {
      this.renderingEngine?.destroy();
    } catch (error) {
      console.warn('[CornerstoneViewportService] The rendering engine was not destroyed', error);
    }
    this.renderingEngine = null;
    // The images and volumes of the session go with it; registrations stay.
    cache.purgeCache();
  }

  // ==================================================================
  // Panes
  // ==================================================================

  /**
   * Gives a pane its element. Nothing is enabled until the pane gets an
   * content, since the family of its viewport comes with it. A new element
   * for a pane with content shows that content on it.
   */
  public attachElement(viewportId: string, element: HTMLDivElement): void {
    this.subscribeToCatalog();
    // Before any mount, so that no end is missed. The same listener is added once.
    this.imageListeners.forEach(([event, listener]) =>
      eventTarget.addEventListener(event, listener)
    );

    let pane = this.panes.get(viewportId);

    if (!pane) {
      pane = {
        viewportId,
        element: null,
        seq: 0,
        status: 'empty',
        statusRequestId: 0,
        followUps: new AbortController(),
      };
      this.panes.set(viewportId, pane);
    }

    if (pane.element === element) {
      return;
    }

    pane.element = element;

    if (pane.requested) {
      const { input } = pane.requested;
      pane.requested = undefined;
      void this.mount(viewportId, input);
    }
  }

  /**
   * Tears a pane down: keeps its presentation for its next appearance, takes
   * it out of its tool and sync groups, and disables its viewport. A pending
   * request resolves `detached`.
   */
  public detachElement(viewportId: string): void {
    this.teardown(viewportId, true);
  }

  private teardown(viewportId: string, keep: boolean): void {
    const pane = this.panes.get(viewportId);

    if (!pane) {
      return;
    }

    pane.followUps.abort();
    this.releaseViewport(pane, keep);
    this.panes.delete(viewportId);

    const previousStatus = pane.status;
    pane.status = 'empty';
    this._broadcastEvent(EVENTS.RENDER_STATE_CHANGED, {
      viewportId,
      requestId: pane.seq,
      status: 'empty',
      previousStatus,
      state: { viewportId, status: 'empty', requestId: pane.seq },
    } as RenderStateChangedEvent);
  }

  /** The ids of the panes that have an element. */
  public getViewportIds(): string[] {
    return [...this.panes.keys()];
  }

  /** The live Cornerstone viewport with this id on the viewer's engine, or null. */
  public getCornerstoneViewport(viewportId: string): Types.IViewport | null {
    const engine = this.renderingEngine;

    if (!engine || engine.hasBeenDestroyed) {
      return null;
    }

    return engine.getViewport(viewportId) ?? null;
  }

  /** Where a pane is in its lifecycle, as a plain snapshot. */
  public getRenderState(viewportId: string): ViewportRenderState | undefined {
    const pane = this.panes.get(viewportId);
    return pane ? this.snapshot(pane) : undefined;
  }

  /** The OHIF display sets a pane shows now, source first. */
  public getViewportDisplaySets(viewportId: string): OhifTypes.DisplaySet[] {
    const ids = this.panes.get(viewportId)?.committed?.displaySetIds ?? [];
    return this.toDisplaySets(ids);
  }

  // ==================================================================
  // Requests
  // ==================================================================

  /**
   * Runs the last request of a pane again after its mount failed or stopped.
   * This and a request for something else are the only ways such a mount is
   * tried again. A new drop always takes precedence.
   *
   * A video can also stop after its mount, at a frame that the browser cannot
   * decode or load. It mounts again in this pane alone, at the frame it shows.
   */
  public retryMount(viewportId: string): Promise<ViewportRequestResult> | undefined {
    const pane = this.panes.get(viewportId);
    if (!pane?.element || !pane.requested) {
      return;
    }
    if (isStalled(pane.status)) {
      return this.assign(pane, pane.requested.input, true);
    }
    if (hasFailedVideo(pane.element) && this.carryLiveView(pane)) {
      return this.remount(pane);
    }
  }

  /**
   * Asks again for the images that the volumes on display in a pane lack since their load ended.
   * This is no mount: the volumes stay, with the view, the masks and the edits on them, and one
   * call serves every pane that shows them. What fails again can be retried again.
   */
  public retryImages(viewportId: string): void {
    const pane = this.panes.get(viewportId);
    // A pending request replaces what the viewport still shows.
    if (!pane || pane.status === 'requested' || !this.isLive(pane)) {
      return;
    }
    for (const volume of imageVolumesOf(pane.viewport)) {
      if (getVolumeLoadState(volume) === 'incomplete') {
        volume.load();
      }
    }
    // Cornerstone announces the end of a load, not its start.
    this.refreshMissingImages();
  }

  /**
   * Shows the content in a pane. The newest request of a pane wins: it
   * supersedes what is pending, and only the parts that changed are applied,
   * so a new policy, orientation or edit target never remounts or resets the
   * view, and new image layers keep the slice, the framing and the windows.
   * Resolves when the request committed or lost; it never rejects.
   */
  public mount(viewportId: string, input: ViewportMountInput): Promise<ViewportRequestResult> {
    const pane = this.panes.get(viewportId);

    if (!pane?.element) {
      return Promise.resolve({ viewportId, requestId: pane?.seq ?? 0, status: 'detached' });
    }

    return this.assign(pane, input, false);
  }

  private assign(
    pane: Pane,
    input: ViewportMountInput,
    retry: boolean
  ): Promise<ViewportRequestResult> {
    const { viewportId } = pane;
    const resolved = resolveViewportRequest(viewportId, input);

    if (!resolved) {
      const requestId = ++pane.seq;
      const error = new Error(
        `[CornerstoneViewportService] ${viewportId} has no source display set`
      );
      pane.requested = undefined;
      this.setStatus(pane, 'failed', requestId, error);
      return Promise.resolve({ viewportId, requestId, status: 'failed', error });
    }

    const previous = pane.requested;
    const current = pane.mount;

    if (previous && this.isLive(pane) && sameRequest(previous, resolved)) {
      if (isStalled(pane.status)) {
        // The host renders the same request again: what failed waits for a retry.
        if (!retry) {
          return Promise.resolve(this.stalledResult(pane, previous.requestId));
        }
      } else if (current && !current.failed && !current.settled && current.promise) {
        return current.promise;
      } else if (current?.committed) {
        return Promise.resolve({ viewportId, requestId: previous.requestId, status: 'unchanged' });
      }
    }

    const request: PaneRequest = { ...resolved, requestId: ++pane.seq, input };
    pane.requested = request;
    pane.followUps.abort();
    pane.followUps = new AbortController();

    const enable = this.needsEnable(pane, request);

    try {
      if (enable) {
        this.enable(pane, request);
      }
      this.applyGroups(pane, request);
      this.applyDisplay(pane, request);
    } catch (error) {
      this.setStatus(pane, 'failed', request.requestId, error);
      return Promise.resolve({ viewportId, requestId: request.requestId, status: 'failed', error });
    }

    const pending = pane.mount;
    const last = enable ? undefined : this.shownOf(pane);

    if (
      last &&
      pending?.layersOnly &&
      !pending.settled &&
      pending.request.mountKey !== request.mountKey
    ) {
      // A newer request takes back a layer change that still loads: what it
      // adds goes, and the pane shows what it showed, from where it is now.
      this.takeBackLayers(pane, pending, last);
    }

    const mount = pane.mount;

    if (
      !retry &&
      !enable &&
      mount?.settled &&
      !mount.committed &&
      mount.request.mountKey === request.mountKey
    ) {
      // Nothing new to show: the groups and the policy apply, the failed or
      // stopped mount waits for a retry.
      this.setStatus(
        pane,
        mount.failed ? 'failed' : 'cancelled',
        request.requestId,
        mount.failed ? pane.error : undefined
      );
      return Promise.resolve(this.stalledResult(pane, request.requestId));
    }

    const remount =
      enable ||
      !mount ||
      mount.failed ||
      mount.viewport !== pane.viewport ||
      (mount.settled && !mount.committed) ||
      mount.request.contentKey !== request.contentKey ||
      // Entering a centered MPR layout must start at the same world center
      // as its new siblings. setOrientation alone preserves the old slice.
      (request.centerPlane && !mount.request.centerPlane) ||
      (!mount.settled && mount.request.mountKey !== request.mountKey);

    if (remount) {
      const shown = enable ? undefined : this.liveShown(pane);

      if (shown && isLayerChange(shown.request, request)) {
        this.keepPresentation(pane, shown.request);
        // Nothing pending: Cornerstone adds and removes the layers in place.
        if ((!mount || mount.settled) && appendsOrRemovesLayers(shown.request, request)) {
          return this.changeLayers(pane, request, shown);
        }
        // A new draw order, or a mount still pending: mount the source again
        // at the view the reader has.
        pane.carry = this.liveView(pane, request);
      } else if (shown && shown.request.contentKey !== request.contentKey) {
        this.keepPresentation(pane, shown.request);
      }
      // Cornerstone takes a video off before it loads it again, so after a retry that failed only
      // that mount still knows the frame that the pane showed.
      if (
        retry &&
        request.family === 'video' &&
        mount?.failed &&
        mount.carried &&
        mount.request.mountKey === request.mountKey
      ) {
        pane.carry = mount.stored;
      }
      return this.startMount(pane, request);
    }

    if (!mount.settled && mount.promise) {
      // The same content with the same options is loading: this request is its
      // twin, and the commit applies its findings target (`afterCommit`).
      return mount.promise.then(result => ({
        ...result,
        requestId: request.requestId,
        status:
          result.status === 'committed' && pane.requested !== request
            ? 'superseded'
            : result.status,
      }));
    }

    this.applyInPlace(pane, previous, request);
    mount.request = request;
    this.applyTarget(pane, request, previous);
    this.setStatus(pane, pane.status === 'rendered' ? 'rendered' : 'committed', request.requestId);

    return Promise.resolve({ viewportId, requestId: request.requestId, status: 'committed' });
  }

  /**
   * Mounts a display set again in every pane that shows it, keeping each
   * pane's slice, framing and appearance: what a pane needs after the
   * metadata of the display set changed. With `evictCache` the images and the
   * volumes of the display set leave the cache first, so they load again. They
   * do too when no pane shows it: a pane that opens it later, or the statistics
   * of a mask on it, would read pixels of the old metadata (another SUV scale).
   *
   * @internal `displaySetService.notifyDisplaySetUpdated(id, 'reload')` asks for it.
   */
  public async reloadDisplaySet(
    displaySetId: string,
    options: { evictCache?: boolean } = {}
  ): Promise<ViewportRequestResult[]> {
    const panes = [...this.panes.values()].filter(pane => {
      // A loader can announce a replacement buffer while its callers are
      // still waiting. They will already bind that buffer on this mount.
      if (!options.evictCache && pane.mount?.preparation?.ids.has(displaySetId)) {
        return false;
      }
      const request = pane.requested;
      return (
        request?.source === displaySetId ||
        request?.layers.some(layer => layer.displaySetId === displaySetId)
      );
    });

    panes.forEach(pane => this.carryLiveView(pane));

    if (options.evictCache) {
      // Let the subsequent mount report a missing or conflicting row through
      // the normal failed request path. Never evict another owner's data.
      const row = this.servicesManager.services.displaySetService.getDisplaySetByUID(displaySetId);
      const registered = displaySetRegistry.get(displaySetId);
      if (row && !row.madeInClient && (!registered || registered === row)) {
        evictDisplaySet(row);
      }
    }

    return Promise.all(panes.map(pane => this.remount(pane)));
  }

  // ==================================================================
  // Presentation
  // ==================================================================

  /**
   * Keeps the presentation of a pane (slice, framing, appearance) under its
   * presentation ids. The layout owns synchronization membership.
   */
  public storePresentation({ viewportId }: { viewportId: string }): void {
    const pane = this.panes.get(viewportId);
    const shown = pane && this.liveShown(pane);

    if (shown) {
      this.keepPresentation(pane, shown.request);
    }
  }

  /** The presentation of a live pane, as `storePresentation` keeps it. */
  public getPresentations(viewportId: string): Presentations {
    const pane = this.panes.get(viewportId);
    const viewport = this.getCornerstoneViewport(viewportId);

    if (!pane || !viewport || !pane.committed) {
      return {};
    }

    return capturePresentation(
      viewport,
      pane.committed.displaySetIds,
      pane.shown?.request.petUnits
    );
  }

  /**
   * Where the reader is in a display set that a pane shows as its source, as
   * the initial view reference of the viewport. Undefined while
   * the pane shows something else, and for a view without slices.
   *
   * @internal The grid reads it, to come back to this view when it closes findings.
   */
  public getPaneView(
    viewportId: string,
    displaySetId: string
  ): AppTypes.ViewportGrid.ViewportView | undefined {
    if (this.panes.get(viewportId)?.committed?.sourceDisplaySetId !== displaySetId) {
      return undefined;
    }
    const reference = this.getPresentations(viewportId).positionPresentation?.viewReference;
    return reference && { initialViewReference: structuredCopy(reference) };
  }

  /**
   * Applies a presentation to a live pane: the view reference, the framing and
   * the appearance of each display set it names that the pane shows.
   */
  public setPresentations(viewportId: string, presentations: Presentations): void {
    const viewport = this.getCornerstoneViewport(viewportId);

    if (!viewport || !presentations) {
      return;
    }

    const { positionPresentation, lutPresentation } = presentations;
    const pane = this.panes.get(viewportId);
    const shown = pane?.committed?.displaySetIds ?? [];
    for (const [displaySetId, saved] of Object.entries(lutPresentation?.properties ?? {})) {
      const appearance = compatibleAppearance(
        saved,
        lutPresentation.petUnits?.[displaySetId],
        pane?.shown?.request.petUnits[displaySetId]
      );
      if (shown.includes(displaySetId) && appearance) {
        attempt(() => viewport.setDisplaySetAppearance(displaySetId, appearance));
      }
    }

    const reference = positionPresentation?.viewReference;
    if (reference && attempt(() => viewport.isReferenceViewable(reference, WITH_ORIENTATION))) {
      attempt(() => viewport.setViewReference(reference));
    }

    if (
      positionPresentation?.viewPresentation &&
      positionPresentation.viewportType === viewport.type
    ) {
      attempt(() => viewport.setViewFraming(positionPresentation.viewPresentation));
    }

    viewport.render();
  }

  // ==================================================================
  // Navigation
  // ==================================================================

  /**
   * The pane that can show a reference with the least change: the active pane
   * by navigation, then any pane by navigation, then the best aligned pane
   * that can turn to its plane. Null when every pane needs another content.
   */
  public findNavigationCompatibleViewportId(
    activeViewportId: string,
    reference: Types.ViewReference
  ): string | null {
    const active = this.getCornerstoneViewport(activeViewportId);

    if (active && attempt(() => active.isReferenceViewable(reference, WITH_NAVIGATION))) {
      return activeViewportId;
    }

    for (const viewportId of this.panes.keys()) {
      const viewport = this.getCornerstoneViewport(viewportId);
      if (viewport && attempt(() => viewport.isReferenceViewable(reference, WITH_NAVIGATION))) {
        return viewportId;
      }
    }

    for (const { viewportId } of this.getViewportAlignmentData(reference)) {
      const viewport = this.getCornerstoneViewport(viewportId);
      if (viewport && attempt(() => viewport.isReferenceViewable(reference, WITH_ORIENTATION))) {
        return viewportId;
      }
    }

    return null;
  }

  /**
   * The panes ordered by how well their plane fits a reference: by its plane
   * restriction when it has one, else by its view plane normal.
   */
  public getViewportAlignmentData(
    reference: Types.ViewReference
  ): Array<{ viewportId: string; alignmentScore: number }> {
    const { viewPlaneNormal: referenceNormal, planeRestriction } = reference ?? {};
    const inPlane1 = planeRestriction?.inPlaneVector1;
    const inPlane2 = planeRestriction?.inPlaneVector2;
    const data = [];

    for (const viewportId of this.panes.keys()) {
      const viewport = this.getCornerstoneViewport(viewportId);
      const normal = viewport && attempt(() => viewport.getViewReference()?.viewPlaneNormal);

      if (!normal) {
        continue;
      }

      let alignmentScore = 0;
      if (inPlane1 || inPlane2) {
        alignmentScore =
          (inPlane1 ? -Math.abs(vec3.dot(normal, inPlane1)) : 0) +
          (inPlane2 ? -Math.abs(vec3.dot(normal, inPlane2)) : 0);
      } else if (referenceNormal) {
        alignmentScore = Math.abs(vec3.dot(normal, referenceNormal));
      }
      data.push({ viewportId, alignmentScore });
    }

    return data.sort((a, b) => b.alignmentScore - a.alignmentScore);
  }

  // ==================================================================
  // Lifecycle internals
  // ==================================================================

  private needsEnable(pane: Pane, request: PaneRequest): boolean {
    const viewport = pane.viewport;
    return (
      !viewport ||
      viewport.isDestroyed ||
      this.renderingEngine?.getViewport(pane.viewportId) !== viewport ||
      pane.family !== request.family ||
      pane.enabledElement !== pane.element ||
      pane.enabledKey !== enabledKeyOf(request)
    );
  }

  /** Enables the pane's element for the family of the request. */
  private enable(pane: Pane, request: PaneRequest): void {
    const shown = this.shownOf(pane);
    if (shown) {
      this.keepPresentation(pane, shown.request);
    }
    this.releaseListeners(pane);

    const engine = this.getRenderingEngine();
    engine.enableElement({
      viewportId: pane.viewportId,
      element: pane.element,
      type: viewportTypeOf(request.family),
      defaultOptions: {
        background: request.background ?? [0, 0, 0],
        // A volume rendering takes its initial camera at enable time.
        ...(request.family === 'volume3d' && { orientation: request.orientation }),
      },
    });

    const viewport = engine.getViewport(pane.viewportId);

    pane.viewport = viewport;
    pane.family = request.family;
    pane.enabledKey = enabledKeyOf(request);
    pane.enabledElement = pane.element;
    replaceMount(pane);
    pane.shown = undefined;
    pane.carry = undefined;
    pane.committed = undefined;
    pane.appliedDisplay = undefined;
    pane.displayInitialized = false;
    pane.appliedGroups = undefined;
    pane.prefetching = false;
    pane.removeListeners = this.listen(pane, viewport);
  }

  /**
   * Carries the view of a pane over to its next mount. A pending request of the
   * pane mounts something else: it keeps no view.
   */
  private carryLiveView(pane: Pane): boolean {
    const shown = this.liveShown(pane);
    if (!shown || pane.mount !== shown) {
      return false;
    }
    this.keepPresentation(pane, shown.request);
    pane.carry = this.liveView(pane, shown.request);
    return true;
  }

  /** Mounts what a pane was asked for again, as a new request. */
  private remount(pane: Pane): Promise<ViewportRequestResult> {
    const { input } = pane.requested;
    pane.requested = undefined;
    replaceMount(pane);
    return this.mount(pane.viewportId, input);
  }

  private startMount(pane: Pane, request: PaneRequest): Promise<ViewportRequestResult> {
    const carried = pane.carry;
    pane.carry = undefined;
    const stored = carried ?? readPresentation(request.presentationIds);
    const mount: Mount = {
      requestId: request.requestId,
      request,
      viewport: pane.viewport,
      entries: mountEntries(request, stored, !!carried),
      stored,
      carried: !!carried,
      committed: false,
      settled: false,
      failed: false,
    };

    replaceMount(pane, mount);
    this.setStatus(pane, 'requested', request.requestId);
    mount.promise = this.runMount(pane, mount);

    return mount.promise;
  }

  /** Prepare lost buffers for both a full mount and an incremental layer
   * change. Return synchronously for ordinary image ids and live buffers. */
  private prepareDisplaySets(mount: Mount, entries: MountEntry[]): Promise<void> | undefined {
    const { displaySetService } = this.servicesManager.services;
    const rows = mount.entries.map(({ displaySetId }) => ({
      id: displaySetId,
      row: displaySetService.getDisplaySetByUID(displaySetId),
    }));
    const ids = new Set(entries.map(entry => entry.displaySetId));
    const pending = rows.filter(({ id, row }) => ids.has(id) && row?.load && !row.isLoaded);
    if (!pending.length) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    mount.preparation = { controller, ids };
    return Promise.all(pending.map(({ id }) => displaySetService.load(id, { signal })))
      .then(() => {
        if (signal.aborted) {
          throw signal.reason;
        }
        for (const { id, row } of rows) {
          if (row !== displaySetService.getDisplaySetByUID(id)) {
            throw new Error(`Display set "${id}" changed before the viewport could mount it.`);
          }
        }
      })
      .catch(error => {
        controller.abort();
        throw error;
      });
  }

  private async runMount(pane: Pane, mount: Mount): Promise<ViewportRequestResult> {
    const { viewport, requestId } = mount;
    const result = (status: ViewportRequestStatus, error?: unknown): ViewportRequestResult => ({
      viewportId: pane.viewportId,
      requestId,
      status,
      ...(error !== undefined ? { error } : {}),
    });
    let error: unknown;

    try {
      const { displaySetService } = this.servicesManager.services;
      // A source can require asynchronous preparation, e.g. an authorized
      // video URL. The catalog shares that work across simultaneous mounts.
      const preparing = this.prepareDisplaySets(mount, mount.entries);
      if (preparing) {
        await preparing;
        mount.preparation = undefined;
      }
      for (const { displaySetId } of mount.entries) {
        displaySetService.requireRegisteredDisplaySet(displaySetId);
      }
      await viewport.setDisplaySets(...mount.entries);
    } catch (reason) {
      error = reason ?? new Error('setDisplaySets rejected');
    }

    mount.preparation = undefined;
    mount.settled = true;

    if (this.panes.get(pane.viewportId) !== pane) {
      return result('detached');
    }

    // A stale resolve: a newer request or a new viewport instance owns the pane.
    if (pane.mount !== mount || pane.viewport !== viewport || viewport.isDestroyed) {
      return result('superseded');
    }

    if (error !== undefined) {
      // Cornerstone keeps the previous scene when a mount rejects.
      mount.failed = true;
      console.warn(`[CornerstoneViewportService] ${pane.viewportId} could not mount`, error);
      this.setStatus(pane, 'failed', pane.requested?.requestId ?? requestId, error);
      return result('failed', error);
    }

    if (!mount.committed || !showsMount(viewport, mount)) {
      // Stopped without a newer request of this service: another caller's
      // setDisplaySets, or a teardown that this service did not make.
      mount.committed = false;
      this.setStatus(pane, 'cancelled', pane.requested?.requestId ?? requestId);
      return result('cancelled');
    }

    this.afterCommit(pane, mount);
    return result('committed');
  }

  /**
   * Changes the image layers of a pane in place: the new layers are added in
   * their order after the kept ones, then the dropped ones are removed. The
   * source is not mounted again, so the slice, the framing and the windows
   * the reader has stay, also when they change while a layer loads. A layer
   * that fails to load leaves the pane as it was: the layers this change
   * added go again and none is removed.
   */
  private changeLayers(
    pane: Pane,
    request: PaneRequest,
    shown: Mount
  ): Promise<ViewportRequestResult> {
    const shownLayers = shown.entries.slice(1).map(entry => entry.displaySetId);
    const layers = mountEntries(request, readPresentation(request.presentationIds)).slice(1);
    const change: Mount = {
      requestId: request.requestId,
      request,
      viewport: pane.viewport,
      entries: [shown.entries[0], ...layers],
      layersOnly: true,
      committed: false,
      settled: false,
      failed: false,
    };

    replaceMount(pane, change);
    this.setStatus(pane, 'requested', request.requestId);
    change.promise = this.runLayerChange(
      pane,
      change,
      layers.filter(entry => !shownLayers.includes(entry.displaySetId)),
      shownLayers.filter(id => !layers.some(entry => entry.displaySetId === id))
    );

    return change.promise;
  }

  /**
   * Ends a pending layer change: Cornerstone drops an add of a display set
   * that is removed, bound or still loading. The change then resolves
   * superseded, and the pane's mount is again the one it shows.
   */
  private takeBackLayers(pane: Pane, change: Mount, shown: Mount): void {
    const kept = shown.entries.map(entry => entry.displaySetId);
    replaceMount(pane, shown);
    for (const { displaySetId } of change.entries) {
      if (!kept.includes(displaySetId)) {
        attempt(() => change.viewport.removeDisplaySet(displaySetId));
      }
    }
  }

  private async runLayerChange(
    pane: Pane,
    change: Mount,
    added: MountEntry[],
    removed: string[]
  ): Promise<ViewportRequestResult> {
    const { viewport, requestId } = change;
    const result = (status: ViewportRequestStatus, error?: unknown): ViewportRequestResult => ({
      viewportId: pane.viewportId,
      requestId,
      status,
      ...(error !== undefined ? { error } : {}),
    });
    const bound: string[] = [];
    let error: unknown;

    try {
      const preparing = this.prepareDisplaySets(change, added);
      if (preparing) {
        await preparing;
        change.preparation = undefined;
      }
      for (const { displaySetId, options } of added) {
        this.servicesManager.services.displaySetService.requireRegisteredDisplaySet(displaySetId);
        await viewport.addDisplaySet(displaySetId, options);
        // A newer setDisplaySets ends an add without binding it.
        if (pane.mount !== change || !shownDisplaySetIds(viewport).includes(displaySetId)) {
          break;
        }
        bound.push(displaySetId);
      }
    } catch (reason) {
      error = reason ?? new Error('addDisplaySet rejected');
    } finally {
      change.preparation = undefined;
    }

    if (this.panes.get(pane.viewportId) !== pane) {
      change.settled = true;
      return result('detached');
    }

    if (pane.mount !== change || pane.viewport !== viewport || viewport.isDestroyed) {
      change.settled = true;
      return result('superseded');
    }

    if (error !== undefined || bound.length < added.length) {
      for (const displaySetId of bound) {
        attempt(() => viewport.removeDisplaySet(displaySetId));
      }
      change.settled = true;
      if (error !== undefined) {
        change.failed = true;
        console.warn(
          `[CornerstoneViewportService] ${pane.viewportId} could not add a layer`,
          error
        );
        this.setStatus(pane, 'failed', pane.requested?.requestId ?? requestId, error);
        return result('failed', error);
      }
      // Another caller's setDisplaySets ended the add.
      this.setStatus(pane, 'cancelled', pane.requested?.requestId ?? requestId);
      return result('cancelled');
    }

    for (const displaySetId of removed) {
      attempt(() => viewport.removeDisplaySet(displaySetId));
    }
    change.settled = true;
    change.committed = showsMount(viewport, change);

    if (!change.committed) {
      this.setStatus(pane, 'cancelled', pane.requested?.requestId ?? requestId);
      return result('cancelled');
    }

    this.afterLayerChange(pane, change);
    return result('committed');
  }

  /** What follows a change of layers: the looks the request changed, the target, the events. */
  private afterLayerChange(pane: Pane, change: Mount): void {
    const { viewport, request } = change;
    const before = pane.shown?.request;
    const latest = pane.requested ?? request;

    for (const layer of request.layers) {
      const kept = before?.layers.find(entry => entry.displaySetId === layer.displaySetId);
      if (
        kept &&
        layer.appearance &&
        stableStringify(layer.appearance) !== stableStringify(kept.appearance)
      ) {
        attempt(() => viewport.setDisplaySetAppearance(layer.displaySetId, layer.appearance));
      }
    }

    this.applyTarget(pane, latest, before);
    pane.shown = change;
    pane.missingImages = getMissingImages(imageVolumesOf(viewport));
    pane.committed = {
      requestId: change.requestId,
      displaySetIds: change.entries.map(entry => entry.displaySetId),
      sourceDisplaySetId: request.source,
    };
    this.setStatus(pane, 'committed', latest.requestId);
    viewport.render();
    this.broadcastDataChanged(pane, change.requestId);
  }

  /** What follows a commit, in order: the view, the target, the state, the events. */
  private afterCommit(pane: Pane, mount: Mount): void {
    const { viewport, request } = mount;
    const latest = pane.requested ?? request;

    // Cornerstone resets to the viewport options. Keep them aligned with
    // the last committed plane even when a pane is reused for another source.
    if (request.family === 'planar') {
      (viewport as PlanarViewport).defaultOptions.orientation = request.orientation;
    }

    applyMountView(mount);

    // Only a planar mount takes its reference as an option. A video starts at its
    // first frame, so a carried one goes back to the frame that this pane showed.
    const reference = mount.carried
      ? request.family === 'video' && mount.stored?.viewReference
      : request.family !== 'planar' && request.initialViewReference;
    if (reference && attempt(() => viewport.isReferenceViewable(reference, WITH_NAVIGATION))) {
      attempt(() => viewport.setViewReference(reference));
    }

    if (request.family === 'planar' && !pane.prefetching && pane.element) {
      pane.prefetching = !!attempt(() => {
        csToolsUtilities.stackContextPrefetch.enable(pane.element);
        return true;
      });
    }

    this.applyTarget(pane, latest, undefined);

    pane.shown = mount;
    pane.missingImages = getMissingImages(imageVolumesOf(viewport));
    pane.committed = {
      requestId: mount.requestId,
      displaySetIds: mount.entries.map(entry => entry.displaySetId),
      sourceDisplaySetId: request.source,
    };
    this.setStatus(pane, 'committed', latest.requestId);
    viewport.render();
    this.broadcastDataChanged(pane, mount.requestId);
  }

  /**
   * Applies what changed between two requests for the same content, on the
   * committed viewport: the plane, a new starting reference or image, the
   * layer appearances and the starting view state. A field that did not
   * change is never written again.
   */
  private applyInPlace(pane: Pane, previous: PaneRequest | undefined, request: PaneRequest): void {
    const viewport = pane.viewport;
    const changed = (read: (r: PaneRequest) => unknown) =>
      stableStringify(previous ? read(previous) : undefined) !== stableStringify(read(request));

    if (request.family === 'planar' && changed(r => r.orientation)) {
      const planar = viewport as PlanarViewport;
      const live = attempt(() => planar.getViewState().orientation);
      if (stableStringify(live) === stableStringify(request.orientation)) {
        // The pane turned already, as a measurement jump turns it: keep its slice.
        planar.defaultOptions.orientation = request.orientation;
      } else if (planar.canRenderOrientation(request.orientation)) {
        planar.setOrientation(request.orientation);
        planar.defaultOptions.orientation = request.orientation;
      } else {
        console.warn(
          `[CornerstoneViewportService] ${pane.viewportId} cannot show the orientation`,
          request.orientation
        );
      }
    }

    if (request.initialViewReference && changed(r => r.initialViewReference)) {
      const reference = request.initialViewReference;
      if (attempt(() => viewport.isReferenceViewable(reference, WITH_ORIENTATION))) {
        attempt(() => viewport.setViewReference(reference));
      }
    } else if (request.initialImageIdIndex !== undefined && changed(r => r.initialImageIdIndex)) {
      const imageId = this.registeredImageIds(request.source)[request.initialImageIdIndex];
      if (imageId) {
        const reference = { referencedImageId: imageId } as Types.ViewReference;
        if (attempt(() => viewport.isReferenceViewable(reference, WITH_NAVIGATION))) {
          attempt(() => viewport.setViewReference(reference));
        }
      }
    }

    const appearances = (r: PaneRequest) =>
      Object.fromEntries([
        [r.source, r.sourceAppearance],
        ...r.layers.map(layer => [layer.displaySetId, layer.appearance]),
      ]);
    const before = previous ? appearances(previous) : {};
    for (const [displaySetId, appearance] of Object.entries(appearances(request))) {
      if (appearance && stableStringify(appearance) !== stableStringify(before[displaySetId])) {
        attempt(() => viewport.setDisplaySetAppearance(displaySetId, appearance));
      }
    }

    if (request.initialViewState && changed(r => r.initialViewState)) {
      attempt(() => viewport.setViewState(request.initialViewState));
    }

    viewport.render();
  }

  /** Writes the tool and sync groups that changed for this viewport instance. */
  private applyGroups(pane: Pane, request: PaneRequest): void {
    const { toolGroupService, syncGroupService } = this.servicesManager.services;
    const engineId = this.getRenderingEngine().id;
    const previous = pane.appliedGroups;

    if (previous?.toolGroupId !== request.toolGroupId) {
      if (previous) {
        toolGroupService?.removeViewportFromToolGroup(pane.viewportId, engineId);
      }
      toolGroupService?.addViewportToToolGroup(pane.viewportId, engineId, request.toolGroupId);
    }

    const before = previous?.syncGroups ?? [];
    const after = request.syncGroups;
    const equivalent = (
      group: ViewportRequest['syncGroups'][number],
      list: ViewportRequest['syncGroups']
    ) =>
      list.some(
        candidate =>
          syncGroupId(candidate) === syncGroupId(group) &&
          stableStringify(candidate) === stableStringify(group)
      );
    for (const group of before) {
      if (!equivalent(group, after)) {
        syncGroupService?.disconnectViewport(pane.viewportId, engineId, syncGroupId(group));
      }
    }
    const added = after.filter(group => !equivalent(group, before));
    if (added.length) {
      syncGroupService?.connectViewport(pane.viewportId, engineId, added);
    }

    pane.appliedGroups = {
      toolGroupId: request.toolGroupId,
      syncGroups: request.syncGroups,
    };
  }

  /** Writes the findings policy that changed for this viewport instance. */
  private applyDisplay(pane: Pane, request: PaneRequest): void {
    applyDisplayPolicy(
      pane.viewport,
      request.display,
      pane.appliedDisplay,
      !pane.displayInitialized
    );
    pane.displayInitialized = true;
    pane.appliedDisplay = request.display;
  }

  /** Chooses the request's edit target when it differs from the one it had. */
  private applyTarget(pane: Pane, request: PaneRequest, previous: PaneRequest | undefined): void {
    const target = request.display?.activeSegmentationId;

    if (!target || (previous && previous.display?.activeSegmentationId === target)) {
      return;
    }

    applyActiveSegmentation(pane.viewport, target, pane.followUps.signal);
  }

  /** Listens to what a viewport instance commits and draws. */
  private listen(pane: Pane, viewport: Types.IViewport): () => void {
    const element = viewport.element;

    const onDisplaySetsChanged = (evt: Event) => {
      const detail = (evt as CustomEvent<{ viewportId: string; sourceDisplaySetId?: string }>)
        .detail;
      if (detail?.viewportId !== pane.viewportId || pane.viewport !== viewport) {
        return;
      }

      const displaySetIds = shownDisplaySetIds(viewport);
      const mount = pane.mount;

      if (
        mount &&
        !mount.settled &&
        !mount.committed &&
        mount.viewport === viewport &&
        sameIds(
          displaySetIds,
          mount.entries.map(entry => entry.displaySetId)
        ) &&
        detail.sourceDisplaySetId === mount.entries[0]?.displaySetId
      ) {
        // The service's own call committed: runMount finishes it. Until then
        // `pane.committed` is what the viewport showed before this commit.
        mount.committed = true;
        mount.replacedSource =
          pane.committed?.sourceDisplaySetId ?? this.shownOf(pane)?.request.source;
        return;
      }

      if (mount && !mount.settled) {
        // An older call committed while the newer one loads.
        pane.committed = {
          displaySetIds,
          sourceDisplaySetId: detail.sourceDisplaySetId,
        };
        return;
      }

      pane.committed = { displaySetIds, sourceDisplaySetId: detail.sourceDisplaySetId };
      this.refreshMissingImages();
      this.broadcastDataChanged(pane, undefined);
    };

    const onRendered = () => {
      const mount = pane.mount;
      if (
        pane.viewport === viewport &&
        pane.status === 'committed' &&
        mount?.committed &&
        mount.viewport === viewport
      ) {
        this.setStatus(pane, 'rendered', pane.statusRequestId);
      }
    };

    element.addEventListener(Enums.Events.DISPLAY_SETS_CHANGED, onDisplaySetsChanged);
    element.addEventListener(Enums.Events.IMAGE_RENDERED, onRendered);

    return () => {
      element.removeEventListener(Enums.Events.DISPLAY_SETS_CHANGED, onDisplaySetsChanged);
      element.removeEventListener(Enums.Events.IMAGE_RENDERED, onRendered);
    };
  }

  private releaseListeners(pane: Pane): void {
    pane.removeListeners?.();
    pane.removeListeners = undefined;
  }

  /** Keeps the presentation when asked, leaves the groups and disables the pane's viewport. */
  private releaseViewport(pane: Pane, keep: boolean): void {
    const engine = this.renderingEngine;
    const viewport = pane.viewport;

    this.releaseListeners(pane);
    pane.carry = undefined;

    if (!engine || engine.hasBeenDestroyed || !viewport || viewport.isDestroyed) {
      replaceMount(pane);
      pane.viewport = undefined;
      pane.shown = undefined;
      return;
    }

    const shown = keep ? this.shownOf(pane) : undefined;
    if (shown) {
      this.keepPresentation(pane, shown.request);
    }

    const { toolGroupService, syncGroupService } = this.servicesManager.services;
    attempt(() => toolGroupService?.removeViewportFromToolGroup(pane.viewportId, engine.id));
    attempt(() => syncGroupService?.disconnectViewport(pane.viewportId, engine.id));

    if (pane.prefetching && pane.element) {
      attempt(() => csToolsUtilities.stackContextPrefetch.disable(pane.element));
    }

    attempt(() => engine.disableElement(pane.viewportId));
    pane.viewport = undefined;
    replaceMount(pane);
    pane.shown = undefined;
  }

  /** Writes the pane's current presentation. */
  private keepPresentation(pane: Pane, request: PaneRequest): void {
    const viewport = pane.viewport;

    if (!viewport || viewport.isDestroyed || !pane.committed) {
      return;
    }

    writePresentation(
      request.presentationIds,
      capturePresentation(viewport, pane.committed.displaySetIds, request.petUnits)
    );
  }

  /** The last commit of the pane, while the pane has its viewport instance. */
  private shownOf(pane: Pane): Mount | undefined {
    const { shown, viewport } = pane;
    return shown?.committed && viewport && !viewport.isDestroyed && shown.viewport === viewport
      ? shown
      : undefined;
  }

  /** The last commit of the pane, while the live viewport still shows it. */
  private liveShown(pane: Pane): Mount | undefined {
    const shown = this.shownOf(pane);
    return shown && this.isLive(pane) && showsMount(pane.viewport, shown) ? shown : undefined;
  }

  /**
   * The view the reader has in a pane, for a mount of the same source to
   * carry over: the reference, the framing (zoom, pan, rotation, flips) and
   * the looks of what it shows, as they are. Only a layer it does not show
   * takes the look that the pane kept of it, as a mount does.
   */
  private liveView(pane: Pane, request: PaneRequest): StoredPresentation | undefined {
    const viewport = pane.viewport;

    if (!viewport || viewport.isDestroyed) {
      return undefined;
    }

    const shown = shownDisplaySetIds(viewport);
    const { positionPresentation, lutPresentation } = capturePresentation(viewport, shown);
    const saved = readPresentation(request.presentationIds);
    const kept = Object.entries(saved?.appearances ?? {});

    return {
      viewReference: positionPresentation?.viewReference,
      framing: positionPresentation?.viewPresentation,
      viewportType: positionPresentation?.viewportType,
      petUnits: { ...saved?.petUnits, ...pane.shown?.request.petUnits },
      appearances: {
        ...Object.fromEntries(kept.filter(([displaySetId]) => !shown.includes(displaySetId))),
        ...lutPresentation?.properties,
      },
    };
  }

  /** The answer to a request of a pane whose mount failed or stopped. */
  private stalledResult(pane: Pane, requestId: number): ViewportRequestResult {
    return {
      viewportId: pane.viewportId,
      requestId,
      status: pane.status === 'failed' ? 'failed' : 'cancelled',
      ...(pane.status === 'failed' && pane.error !== undefined ? { error: pane.error } : {}),
    };
  }

  /** Remounts the panes of a display set whose metadata changed. */
  private subscribeToCatalog(): void {
    const { displaySetService } = this.servicesManager.services;

    if (this.catalogSubscription || !displaySetService?.subscribe) {
      return;
    }

    const event = displaySetService.EVENTS?.DISPLAY_SET_UPDATED;
    if (!event) {
      return;
    }

    this.catalogSubscription = displaySetService.subscribe(
      event,
      ({ displaySetInstanceUID, change }: OhifTypes.DisplaySetUpdate) => {
        if (change === 'reload' || change === 'remount') {
          void this.reloadDisplaySet(displaySetInstanceUID, { evictCache: change === 'reload' });
          return;
        }

        // Metadata such as the description of a computed image can change in
        // place. Give observers of the committed scene a fresh snapshot without
        // announcing a mount, reloading pixels or interrupting a pending request.
        for (const pane of this.panes.values()) {
          if (pane.committed?.displaySetIds.includes(displaySetInstanceUID)) {
            if (change === 'pixels') {
              pane.viewport?.render();
            }
            pane.committed = { ...pane.committed };
            this.broadcastStateChanged(pane);
          }
        }
      }
    );
  }

  /** A load of a volume ended, with all of its images or without some. */
  private readonly onVolumeLoadEnded = ({
    detail: { volumeId },
  }: Types.EventTypes.ImageVolumeLoadingCompletedEvent) => {
    const volume = cache.getVolume(volumeId);
    if (volume) {
      noteVolumeLoadEnded(volume);
    }
    this.refreshMissingImages();
  };

  /** The cache dropped an image. A volume on display that had it lacks it until the next load. */
  private readonly onImageRemoved = ({
    detail: { imageId },
  }: Types.EventTypes.ImageCacheImageRemovedEvent) => {
    const isOnDisplay = (pane: Pane) =>
      this.isLive(pane) &&
      imageVolumesOf(pane.viewport).some(volume => volume.getImageIdIndex(imageId) !== undefined);
    if (this.isImageCheckPending || ![...this.panes.values()].some(isOnDisplay)) {
      return;
    }
    // The cache can drop many images in one go: read the panes once, after the last of them.
    this.isImageCheckPending = true;
    queueMicrotask(() => {
      this.isImageCheckPending = false;
      this.refreshMissingImages();
    });
  };
  private isImageCheckPending = false;

  private readonly imageListeners = [
    [Enums.Events.IMAGE_VOLUME_LOADING_COMPLETED, this.onVolumeLoadEnded],
    [Enums.Events.IMAGE_CACHE_IMAGE_REMOVED, this.onImageRemoved],
  ] as Array<[string, EventListener]>;

  /** Reads again which images the panes lack, and tells of each pane where that changed. */
  private refreshMissingImages(): void {
    for (const pane of this.panes.values()) {
      const missingImages = this.isLive(pane)
        ? getMissingImages(imageVolumesOf(pane.viewport))
        : undefined;
      if (missingImages !== pane.missingImages) {
        pane.missingImages = missingImages;
        this.broadcastStateChanged(pane);
      }
    }
  }

  private performResize(): void {
    const engine = this.renderingEngine;

    if (!engine || engine.hasBeenDestroyed) {
      return;
    }

    const elements = [...this.panes.values()].map(pane => pane.element).filter(Boolean);
    if (
      elements.length &&
      elements.every(element => element.clientWidth === 0 && element.clientHeight === 0)
    ) {
      // A draw at size 0 leaves a viewport black until it is enabled again.
      return;
    }

    try {
      // The engine preserves world scale through resize. In a fitted pane
      // that crops the image when a side panel opens. Let fit follow the pane
      // bounds, while leaving manual zoom, pixel scale and display areas alone.
      const fit: PlanarViewport[] = [];
      for (const { viewport, committed } of this.panes.values()) {
        if (viewport?.type !== Enums.ViewportType.PLANAR || !committed) {
          continue;
        }
        const planar = viewport as PlanarViewport;
        const view = planar.getViewState();
        if (view.scaleMode === 'fit' && !view.displayArea && isUnitScale(view.scale)) {
          fit.push(planar);
        }
      }
      engine.resize(true, true);
      for (const planar of fit) {
        if (!isUnitScale(planar.getViewState().scale)) {
          planar.setViewState({ scale: [1, 1] });
          planar.render();
        }
      }
    } catch (error) {
      console.warn('[CornerstoneViewportService] Resize failed', error);
    }
  }

  private setStatus(pane: Pane, status: ViewportStatus, requestId: number, error?: unknown): void {
    const previousStatus = pane.status;

    if (previousStatus === status && pane.statusRequestId === requestId && !error) {
      return;
    }

    pane.status = status;
    pane.statusRequestId = requestId;
    pane.error = status === 'failed' ? error : undefined;
    this.broadcastStateChanged(pane, previousStatus);
  }

  private broadcastStateChanged(pane: Pane, previousStatus = pane.status): void {
    this._broadcastEvent(EVENTS.RENDER_STATE_CHANGED, {
      viewportId: pane.viewportId,
      requestId: pane.statusRequestId,
      status: pane.status,
      previousStatus,
      state: this.snapshot(pane),
    } as RenderStateChangedEvent);
  }

  private broadcastDataChanged(pane: Pane, requestId: number | undefined): void {
    const viewport = pane.viewport;
    const committed = pane.committed;

    if (!viewport || !committed) {
      return;
    }

    this._broadcastEvent(EVENTS.VIEWPORT_DATA_CHANGED, {
      viewportId: pane.viewportId,
      requestId,
      viewport,
      displaySetIds: committed.displaySetIds,
      sourceDisplaySetId: committed.sourceDisplaySetId,
      displaySets: this.toDisplaySets(committed.displaySetIds),
    } as ViewportDataChangedEvent);
  }

  private snapshot(pane: Pane): ViewportRenderState {
    return Object.freeze({
      viewportId: pane.viewportId,
      status: pane.status,
      requestId: pane.statusRequestId,
      family: pane.family,
      requested: pane.requested?.content,
      committed: pane.committed,
      missingImages: pane.missingImages,
      ...(pane.error !== undefined ? { error: pane.error } : {}),
    });
  }

  private isLive(pane: Pane): boolean {
    const viewport = pane.viewport;
    return !!viewport && !viewport.isDestroyed && pane.enabledElement === pane.element;
  }

  private toDisplaySets(ids: readonly string[]): OhifTypes.DisplaySet[] {
    const { displaySetService } = this.servicesManager.services;
    return ids.map(id => displaySetService?.getDisplaySetByUID(id)).filter(Boolean);
  }

  private registeredImageIds(displaySetId: string): string[] {
    const { displaySetService } = this.servicesManager.services;
    return imageIdsOf(
      displaySetService?.getDisplaySetByUID(displaySetId) ??
        ({ displaySetInstanceUID: displaySetId } as OhifTypes.DisplaySet)
    );
  }
}

/**
 * The entries of one `setDisplaySets` call: the source with its plane, its
 * start and its appearance, then the layers. A kept presentation of the pane
 * restores the slice and the appearance the user left; an explicit reference
 * of the request wins over it. A carried view is where the reader is now: it
 * wins over where the request starts.
 */
function mountEntries(
  request: ViewportRequest,
  stored: StoredPresentation | undefined,
  carried = false
): MountEntry[] {
  const appearanceOf = (displaySetId: string, requested?: Record<string, unknown>) => {
    const kept = compatibleAppearance(
      stored?.appearances?.[displaySetId],
      stored?.petUnits?.[displaySetId],
      request.petUnits[displaySetId]
    );
    const merged = { ...(requested ?? {}), ...(kept ?? {}) };
    return Object.keys(merged).length ? merged : undefined;
  };
  const withAppearance = (
    options: Record<string, unknown>,
    appearance?: Record<string, unknown>
  ) => (appearance ? { ...options, appearance } : options);

  const sourceOptions: Record<string, unknown> = { role: 'source' };

  if (request.family === 'planar') {
    sourceOptions.orientation = request.orientation;
    const kept =
      stored?.viewportType === Enums.ViewportType.PLANAR ? stored.viewReference : undefined;
    const reference = carried && kept ? kept : (request.initialViewReference ?? kept);
    if (reference) {
      sourceOptions.initialViewReference = reference;
    }
    if (request.initialImageIdIndex !== undefined && !(carried && kept)) {
      sourceOptions.initialImageIdIndex = request.initialImageIdIndex;
    }
  }

  return [
    {
      displaySetId: request.source,
      options: withAppearance(
        sourceOptions,
        appearanceOf(request.source, request.sourceAppearance)
      ),
    },
    ...request.layers.map(layer => ({
      displaySetId: layer.displaySetId,
      options: withAppearance(
        { role: 'overlay' },
        appearanceOf(layer.displaySetId, layer.appearance)
      ),
    })),
  ];
}

/**
 * Cornerstone retains the camera and time pin across mounts. Replace those
 * when the source changes, preserving the new slice and orientation. Write a
 * saved view directly so linked panes never see an intermediate fit.
 */
function applyMountView({ viewport, request, stored, replacedSource, entries, carried }: Mount) {
  const changed =
    request.family === 'planar' &&
    replacedSource !== undefined &&
    replacedSource !== request.source;
  const framing = stored?.viewportType === viewport.type ? stored.framing : undefined;
  let state = carried ? undefined : request.initialViewState;

  if (changed) {
    const reference = entries[0].options.initialViewReference as Types.ViewReference | undefined;
    const planar = viewport as PlanarViewport;
    if (
      reference?.dimensionGroupNumber === undefined &&
      planar.getViewState().dimensionGroupNumber !== undefined
    ) {
      state = { ...state, dimensionGroupNumber: undefined };
    }
    if (!framing) {
      state = { ...freshPlanarFraming(), ...state };
    }
  }

  if (framing) {
    const saved: Types.ViewFraming = changed
      ? {
          zoom: 1,
          pan: [0, 0],
          rotation: 0,
          flipHorizontal: false,
          flipVertical: false,
          displayArea: undefined,
          ...framing,
        }
      : framing;
    attempt(() => viewport.setViewFraming(saved));
  }
  if (state) {
    attempt(() => viewport.setViewState(state));
  }
}

/**
 * The framing of a planar viewport that never showed anything: fitted to the
 * pane and centred, neither rotated nor flipped, without a display area. A
 * view state write, not `resetViewState`: a reset fires CAMERA_RESET, which
 * the crosshairs take for the reader's reset of every pane of their group.
 */
function freshPlanarFraming(): Partial<PlanarViewState> {
  return {
    anchorWorld: undefined,
    anchorCanvas: [0.5, 0.5],
    scale: [1, 1],
    scaleMode: 'fit',
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
    displayArea: undefined,
  };
}

/**
 * Whether the viewport shows the entries of a mount: the same display sets in
 * the same order and, on a planar viewport, the same plane. An older call that
 * committed the same display sets in another plane is not this mount.
 */
function showsMount(viewport: Types.IViewport, mount: Mount): boolean {
  const shown = attempt(() => viewport.getDisplaySets({ includeSegmentations: false })) ?? [];

  if (
    !sameIds(
      shown.map(entry => entry.displaySetId),
      mount.entries.map(e => e.displaySetId)
    )
  ) {
    return false;
  }

  if (mount.request.family !== 'planar') {
    return true;
  }

  const shownOrientation =
    (shown[0]?.options as { orientation?: unknown } | undefined)?.orientation ??
    Enums.OrientationAxis.ACQUISITION;
  const requestedOrientation =
    mount.entries[0].options.orientation ?? Enums.OrientationAxis.ACQUISITION;

  return stableStringify(shownOrientation) === stableStringify(requestedOrientation);
}

function shownDisplaySetIds(viewport: Types.IViewport): string[] {
  return (
    attempt(() => viewport.getDisplaySets({ includeSegmentations: false }))?.map(
      entry => entry.displaySetId
    ) ?? []
  );
}

/**
 * The volumes that the image layers on display are drawn from, not those of masks. A layer has the
 * `volumeId` option only while it is drawn from its volume. `getVolumeIds` also names the cached
 * volume of a stack, which another viewport loaded: this one shows none of its images.
 */
function imageVolumesOf(viewport: Types.IViewport): Types.IImageVolume[] {
  const layers = attempt(() => viewport.getDisplaySets({ includeSegmentations: false })) ?? [];
  return layers.flatMap(({ options }) => {
    const { volumeId } = (options ?? {}) as { volumeId?: string };
    return (volumeId && cache.getVolume(volumeId)) || [];
  });
}

function isUnitScale(scale: number | readonly number[] | undefined): boolean {
  return typeof scale === 'number' ? scale === 1 : scale?.[0] === 1 && scale?.[1] === 1;
}

/** Removes the images and the volumes of a display set from the cache. */
function evictDisplaySet(descriptor: OhifTypes.DisplaySet): void {
  const imageIds = new Set(descriptor.imageIds ?? []);

  for (const volume of cache.getVolumes()) {
    if (
      volume.volumeId === descriptor.volumeId ||
      volume.imageIds?.some(imageId => imageIds.has(imageId))
    ) {
      attempt(() => cache.removeVolumeLoadObject(volume.volumeId));
    }
  }

  for (const imageId of imageIds) {
    if (cache.getImageLoadObject(imageId)) {
      attempt(() => cache.removeImageLoadObject(imageId, { force: true }));
    }
  }
}

/** Display-only changes retain the mount and its pending source request. */
function replaceMount(pane: Pane, next?: Mount): void {
  const previous = pane.mount;
  pane.mount = next;
  previous?.preparation?.controller.abort();
}

/** A pane whose last mount failed or stopped: it waits for a retry or another request. */
function isStalled(status: ViewportStatus): boolean {
  return status === 'failed' || status === 'cancelled';
}

/**
 * Whether a request changes only the image layers over a planar source: the
 * same source and series, plane and start, and other layers. 3D and the other
 * families mount again.
 */
function isLayerChange(shown: PaneRequest, next: PaneRequest): boolean {
  return (
    shown.family === 'planar' &&
    next.family === 'planar' &&
    sourceKeyOf(shown) === sourceKeyOf(next) &&
    !sameIds(layerIdsOf(shown), layerIdsOf(next))
  );
}

/**
 * Whether a layer change keeps the draw order with adds alone: the kept layers
 * in their order, then the new ones.
 */
function appendsOrRemovesLayers(shown: PaneRequest, next: PaneRequest): boolean {
  const before = layerIdsOf(shown);
  const after = layerIdsOf(next);
  return sameIds(after, [
    ...before.filter(id => after.includes(id)),
    ...after.filter(id => !before.includes(id)),
  ]);
}

function layerIdsOf(request: PaneRequest): string[] {
  return request.layers.map(layer => layer.displaySetId);
}

/** What a request asks of its source: a change of it mounts the source again. */
function sourceKeyOf(request: PaneRequest): string {
  const sourceDisplaySet =
    request.input.displaySets?.find(
      displaySet => displaySet?.displaySetInstanceUID === request.source
    ) ?? ({ displaySetInstanceUID: request.source } as OhifTypes.DisplaySet);

  return stableStringify([
    request.source,
    imageIdsOf(sourceDisplaySet).length,
    request.orientation,
    request.centerPlane,
    request.initialImageIdIndex,
    request.initialViewReference,
    request.initialViewState,
    request.sourceAppearance,
  ]);
}

function sameRequest(a: ViewportRequest, b: ViewportRequest): boolean {
  return (
    a.mountKey === b.mountKey &&
    stableStringify(a.display) === stableStringify(b.display) &&
    a.toolGroupId === b.toolGroupId &&
    stableStringify(a.syncGroups) === stableStringify(b.syncGroups) &&
    stableStringify(a.background) === stableStringify(b.background) &&
    stableStringify(a.presentationIds) === stableStringify(b.presentationIds)
  );
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function enabledKeyOf(request: ViewportRequest): string {
  return stableStringify([
    request.background ?? [0, 0, 0],
    request.family === 'volume3d' ? request.orientation : undefined,
  ]);
}

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

export default CornerstoneViewportService;
export { EVENTS as CORNERSTONE_VIEWPORT_SERVICE_EVENTS };
