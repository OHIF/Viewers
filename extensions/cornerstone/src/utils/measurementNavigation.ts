import {
  cache,
  displaySetRegistry,
  PlanarViewport,
  StreamingDynamicImageVolume,
  utilities as csUtils,
  type Types as CoreTypes,
} from '@cornerstonejs/core';
import { context } from '@cornerstonejs/tools';

import { getCenterExtent } from './getCenterExtent';
import {
  normalizeOrientation,
  stableStringify,
} from '../services/ViewportService/resolveViewportRequest';

/** At high zoom a jump can select the right slice but leave the finding
 * outside the pane. Project the points in the current plane so rotations,
 * anisotropic scales and different pane sizes all use the same margin.
 */
export function frameMeasurement(
  viewport: Pick<PlanarViewport, 'worldToCanvas' | 'element' | 'getScale' | 'setViewState'>,
  points: unknown
) {
  if (
    !Array.isArray(points) ||
    !points.length ||
    !points.every(
      point =>
        point?.length === 3 &&
        Number.isFinite(point[0]) &&
        Number.isFinite(point[1]) &&
        Number.isFinite(point[2])
    )
  ) {
    return;
  }
  const { clientWidth, clientHeight } = viewport.element;
  if (!clientWidth || !clientHeight) {
    return;
  }
  const { center } = getCenterExtent({ points });
  const [cx, cy] = viewport.worldToCanvas(center);
  const [sx, sy] = viewport.getScale();
  // Keep the user's framing for a finding already in view. At high
  // magnification, leave half the pane for the surrounding anatomy.
  const margin = Math.max(sx, sy) > 1 ? 0.25 : 0;
  let fits = true;
  let radius = 0;
  for (const point of points) {
    const [x, y] = viewport.worldToCanvas(point);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return;
    }
    radius = Math.max(radius, Math.abs(x - cx) / clientWidth, Math.abs(y - cy) / clientHeight);
    if (
      Math.abs(x / clientWidth - 0.5) > 0.5 - margin ||
      Math.abs(y / clientHeight - 0.5) > 0.5 - margin
    ) {
      fits = false;
    }
  }
  if (!fits) {
    const factor = Math.min(1, (0.5 - margin) / radius);
    viewport.setViewState({
      anchorWorld: center,
      anchorCanvas: [0.5, 0.5],
      scale: [sx * factor, sy * factor],
    });
  }
}

/** The keys of a Cornerstone view reference, which annotation metadata extends. */
const VIEW_REFERENCE_KEYS = [
  'FrameOfReferenceUID',
  'displaySetId',
  'planeRestriction',
  'referencedImageId',
  'referencedImageURI',
  'multiSliceReference',
  'cameraFocalPoint',
  'viewPlaneNormal',
  'viewUp',
  'sliceIndex',
  'dimensionGroupNumber',
  'volumeId',
  'bounds',
] as const;

const WITH_NAVIGATION = { withNavigation: true, withOrientation: false };

/** Families of panes that cannot show a slice of a measurement. */
const NOT_PLANAR = new Set(['volume3d', 'video', 'wholeslide', 'ecg']);

export type MeasurementNavigation =
  /** A pane that could show the measurement turned to it. */
  | { status: 'navigated'; viewportId: string }
  /** A pane opened the measurement's display set at the measurement. */
  | { status: 'opened'; viewportId: string }
  /** A newer navigation, or another change of the pane, came first. */
  | { status: 'superseded' }
  | { status: 'failed'; reason: string };

type NavigatorServices = Pick<
  AppTypes.Services,
  'cornerstoneViewportService' | 'viewportGridService'
>;

/**
 * The view reference of an annotation: its metadata without the tool's own
 * fields, as a plain copy, so that viewport content holds no live record.
 */
export function viewReferenceOf(metadata: Record<string, unknown> | undefined) {
  if (!metadata) {
    return;
  }
  const reference: Record<string, unknown> = {};
  for (const key of VIEW_REFERENCE_KEYS) {
    const value = metadata[key];
    if (value !== undefined && value !== null) {
      reference[key] = JSON.parse(JSON.stringify(value));
    }
  }
  return Object.keys(reference).length
    ? (reference as unknown as CoreTypes.ViewReference)
    : undefined;
}

function isPlanar(viewportGridService: AppTypes.ViewportGridService, viewportId: string) {
  const viewportType = viewportGridService.getViewportState(viewportId)?.viewportOptions
    ?.viewportType as string | undefined;
  return !viewportType || !NOT_PLANAR.has(viewportType.toLowerCase());
}

type Pane = AppTypes.ViewportGrid.ViewportContent;

function ownsFinding(pane: Pane | undefined, collectionId: string | undefined): boolean {
  if (!collectionId || !pane?.display) {
    return false;
  }
  const { editing, drawTo, collections } = pane.display;
  return editing === false
    ? pane.opened === collectionId && collections?.[collectionId] === 'view'
    : drawTo === collectionId && collections?.[collectionId] === 'edit';
}

/** A compatible image may still exclude the requested collection. */
function allowsFinding(pane: Pane | undefined, collectionId: string | undefined): boolean {
  if (!collectionId) {
    return true;
  }
  const access = pane?.display?.collections?.[collectionId];
  if (access === 'hide') {
    return false;
  }
  return !!access || collectionId === 'default' || !pane?.opened || pane.display?.editing !== false;
}

/** Prefer an existing series, then the active pane, then an unclaimed planar pane. */
function choosePane(
  viewportGridService: AppTypes.ViewportGridService,
  activeViewportId: string,
  displaySetId: string,
  collectionId?: string
): string | undefined {
  const viewportIds = [...viewportGridService.getState().viewports.keys()].filter(id =>
    allowsFinding(viewportGridService.get(id), collectionId)
  );
  const planar = viewportIds.filter(id => isPlanar(viewportGridService, id));
  const showing = planar.filter(id => viewportGridService.get(id)?.source === displaySetId);
  if (showing.length) {
    return showing.includes(activeViewportId) ? activeViewportId : showing[0];
  }
  if (activeViewportId && planar.includes(activeViewportId)) {
    return activeViewportId;
  }
  return (
    planar.find(id => {
      const target = viewportGridService.get(id);
      return !target?.opened && (!target?.display?.drawTo || target.display.drawTo === 'default');
    }) ??
    planar[0] ??
    (viewportIds.includes(activeViewportId) ? activeViewportId : viewportIds[0])
  );
}

/**
 * Waits until the pane shows the display set: its Cornerstone viewport
 * committed a request for it. Resolves `true` then, `false` when that mount
 * failed, and `undefined` when another content of the pane, the signal or
 * the timeout came first.
 */
export function waitForCommit(
  { cornerstoneViewportService, viewportGridService }: NavigatorServices,
  viewportId: string,
  displaySetId: string,
  signal: AbortSignal,
  timeoutMs: number
): Promise<boolean | undefined> {
  return new Promise(resolve => {
    const subscriptions: Array<{ unsubscribe: () => void }> = [];
    let timer: ReturnType<typeof setTimeout>;
    let settled = false;

    const finish = (value: boolean | undefined) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      subscriptions.forEach(subscription => subscription.unsubscribe());
      resolve(value);
    };
    const aborted = () => finish(undefined);

    const check = () => {
      // The grid holds the intent of the pane: only another content there
      // means that something else won.
      if (viewportGridService.get(viewportId)?.source !== displaySetId) {
        return finish(undefined);
      }
      const state = cornerstoneViewportService.getRenderState(viewportId);
      if (state?.requested?.source !== displaySetId) {
        // The host of the pane has not asked for the new content yet: the
        // viewport can still report its previous request.
        return;
      }
      if (state.status === 'failed') {
        return finish(false);
      }
      if (
        (state.status === 'committed' || state.status === 'rendered') &&
        state.committed?.displaySetIds?.[0] === displaySetId
      ) {
        finish(true);
      }
    };

    if (signal.aborted) {
      return finish(undefined);
    }
    signal.addEventListener('abort', aborted);
    timer = setTimeout(() => finish(undefined), timeoutMs);
    const onPane = ({ viewportId: changed }: { viewportId: string }) => {
      if (changed === viewportId) {
        check();
      }
    };
    subscriptions.push(
      cornerstoneViewportService.subscribe(
        cornerstoneViewportService.EVENTS.RENDER_STATE_CHANGED,
        onPane
      ),
      cornerstoneViewportService.subscribe(
        cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
        onPane
      ),
      viewportGridService.subscribe(viewportGridService.EVENTS.GRID_STATE_CHANGED, check)
    );
    check();
  });
}

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function planeOf(viewport: CoreTypes.IViewport): string | undefined {
  return viewport instanceof PlanarViewport
    ? attempt(() => stableStringify(viewport.getViewState().orientation))
    : undefined;
}

/** A loaded finding can be drawn on another series without its source
 * image being present there. Use the physical plane for that jump. Image
 * IDs, slice indices and volume IDs are meaningful only on the source. */
function sharedFindingPlane(
  viewport: CoreTypes.IViewport,
  reference: CoreTypes.ViewReference,
  annotationUID: string
): CoreTypes.ViewReference | undefined {
  const { FrameOfReferenceUID, planeRestriction, viewPlaneNormal } = reference;
  const cameraFocalPoint = planeRestriction?.point ?? reference.cameraFocalPoint;
  if (!FrameOfReferenceUID || !cameraFocalPoint) {
    return;
  }
  // Scope, collection access, the eye and the current dimension group must
  // already admit this annotation. It can be off the current slice.
  if (!context.forViewport(viewport).inspect({ annotationUID })?.visible) {
    return;
  }
  const plane = { FrameOfReferenceUID, planeRestriction, viewPlaneNormal, cameraFocalPoint };
  return viewport.isReferenceViewable(plane, WITH_NAVIGATION) ? plane : undefined;
}

/**
 * The plane of a finding that lies on an image of another series than its own, as the
 * bidirectional of a mask that was drawn on that series. A viewport of its own series does not
 * have the image, and Cornerstone refuses it there. Undefined for any other finding.
 */
function planeOnOwnSeries(
  reference: CoreTypes.ViewReference,
  points: unknown
): CoreTypes.ViewReference | undefined {
  const { FrameOfReferenceUID, displaySetId, dimensionGroupNumber, referencedImageId } = reference;
  const { viewPlaneNormal, viewUp } = reference;
  const imageIds = displaySetId ? displaySetRegistry.get(displaySetId)?.imageIds : undefined;
  const point = Array.isArray(points) ? points[0] : undefined;
  if (
    !referencedImageId ||
    !imageIds?.length ||
    imageIds.includes(referencedImageId) ||
    !viewPlaneNormal ||
    !point
  ) {
    return undefined;
  }
  return {
    FrameOfReferenceUID,
    displaySetId,
    ...(dimensionGroupNumber && { dimensionGroupNumber }),
    viewPlaneNormal,
    viewUp,
    cameraFocalPoint: [...point] as CoreTypes.Point3,
  };
}

/**
 * The reference for a viewport that draws the 4D series of a finding.
 *
 * It leaves out a dimension group that the viewport shows already: Cornerstone
 * would pin a viewport that follows the series to it. For another group it names
 * the volume. The series can be a layer, and without a name Cornerstone looks for
 * the group in the base. Only this viewport goes to the group, and stays there.
 * A reference that does not fit the mounted series is left as it is.
 */
function inDimensionGroup(
  viewport: CoreTypes.IViewport,
  reference: CoreTypes.ViewReference
): CoreTypes.ViewReference {
  const { dimensionGroupNumber, ...inAnyGroup } = reference;
  const { displaySetId, referencedImageId } = reference;
  if (!dimensionGroupNumber || !displaySetId || !(viewport instanceof PlanarViewport)) {
    return reference;
  }
  const volumeId = displaySetRegistry.get(displaySetId)?.volumeId;
  if (
    !volumeId ||
    (reference.volumeId ?? volumeId) !== volumeId ||
    !viewport.getVolumeIds({ includeSegmentations: false }).includes(volumeId)
  ) {
    return reference;
  }
  const volume = cache.getVolume(volumeId);
  const imageIds =
    volume instanceof StreamingDynamicImageVolume
      ? volume.getDimensionGroupImageIds(dimensionGroupNumber)
      : [];
  if (!imageIds.length || (referencedImageId && !imageIds.includes(referencedImageId))) {
    return reference;
  }
  return csUtils.getViewportDimensionGroup(viewport, volume) === dimensionGroupNumber
    ? inAnyGroup
    : { ...reference, volumeId };
}

/**
 * Turns a pane to a reference. A jump that turns the plane of the pane leaves
 * the pane in that plane, and the grid holds what a pane shows: its content
 * takes the plane, so the orientation menu, the presentation of the pane and
 * a later mount follow it, and a pick of the former plane in the menu turns it
 * back. The plane is the one the viewport has, so the host applies nothing
 * again.
 */
function showReference(
  viewportGridService: AppTypes.ViewportGridService,
  viewportId: string,
  viewport: CoreTypes.IViewport,
  reference: CoreTypes.ViewReference,
  points: unknown
) {
  const planeBefore = planeOf(viewport);
  viewport.setViewReference(inDimensionGroup(viewport, reference));

  if (viewport instanceof PlanarViewport) {
    frameMeasurement(viewport, points);
    // A plain copy: the grid holds no part of the live view state.
    const orientation = attempt(() =>
      JSON.parse(JSON.stringify(viewport.getViewState().orientation))
    );
    const pane = viewportGridService.get(viewportId);
    if (
      orientation &&
      pane &&
      planeOf(viewport) !== planeBefore &&
      pane.source === attempt(() => viewport.getSourceDisplaySetId()) &&
      stableStringify(normalizeOrientation(pane.view?.orientation as never)) !==
        stableStringify(orientation)
    ) {
      viewportGridService.update(viewportId, { view: { orientation } });
    }
  }

  viewport.render();
}

/**
 * Takes the viewer to measurements. A pane that can show the measurement
 * with navigation alone turns to it. Else a pane opens the measurement's
 * display set at the measurement, through the grid, and the navigation waits
 * for the pane's Cornerstone viewport to commit it. The newest navigation
 * wins: one that still waits gives up when another starts.
 */
export function createMeasurementNavigator(
  services: NavigatorServices,
  { timeoutMs = 30000 }: { timeoutMs?: number } = {}
) {
  let pending: AbortController | undefined;

  async function navigate({
    reference: ownReference,
    displaySetId,
    activeViewportId,
    annotationUID,
    collectionId,
    points,
  }: {
    annotationUID?: string;
    collectionId?: string;
    points?: unknown;
    reference: CoreTypes.ViewReference | undefined;
    /** The display set to open when no pane can navigate to the reference. */
    displaySetId?: string;
    activeViewportId?: string;
  }): Promise<MeasurementNavigation> {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const { cornerstoneViewportService, viewportGridService } = services;

    if (!ownReference) {
      return { status: 'failed', reason: 'noReference' };
    }
    let reference = ownReference;
    const activeId = activeViewportId ?? viewportGridService.getActiveViewportId();

    // A jump within the active review belongs there even if another pane shows its source.
    const keepReview = ownsFinding(viewportGridService.get(activeId), collectionId);
    let compatibleId = cornerstoneViewportService.findNavigationCompatibleViewportId(
      activeId,
      reference
    );
    const plane = compatibleId ? undefined : planeOnOwnSeries(reference, points);
    if (plane) {
      reference = plane;
      compatibleId = cornerstoneViewportService.findNavigationCompatibleViewportId(
        activeId,
        reference
      );
    }
    if (
      activeId &&
      compatibleId !== activeId &&
      annotationUID &&
      collectionId &&
      viewportGridService.isCollectionShared(collectionId) &&
      isPlanar(viewportGridService, activeId)
    ) {
      const active = cornerstoneViewportService.getCornerstoneViewport(activeId);
      const shared = active && attempt(() => sharedFindingPlane(active, reference, annotationUID));
      if (shared) {
        showReference(viewportGridService, activeId, active, shared, points);
        return { status: 'navigated', viewportId: activeId };
      }
    }
    const compatible =
      compatibleId && cornerstoneViewportService.getCornerstoneViewport(compatibleId);
    if (
      compatible &&
      (!keepReview || compatibleId === activeId) &&
      allowsFinding(viewportGridService.get(compatibleId), collectionId)
    ) {
      showReference(viewportGridService, compatibleId, compatible, reference, points);
      return { status: 'navigated', viewportId: compatibleId };
    }

    if (!displaySetId) {
      return { status: 'failed', reason: 'noDisplaySet' };
    }
    const viewportId = keepReview
      ? activeId
      : choosePane(viewportGridService, activeId, displaySetId, collectionId);
    if (!viewportId) {
      return { status: 'failed', reason: 'noViewport' };
    }

    const opened = await viewportGridService.open(viewportId, displaySetId, {
      ...(collectionId && { collectionId }),
      view: { initialViewReference: reference },
    });
    if (controller.signal.aborted) {
      return { status: 'superseded' };
    }
    if (opened.status !== 'opened') {
      return opened.status === 'aborted'
        ? { status: 'superseded' }
        : { status: 'failed', reason: opened.status };
    }

    const committed = await waitForCommit(
      services,
      viewportId,
      displaySetId,
      controller.signal,
      timeoutMs
    );
    if (committed === undefined || controller.signal.aborted) {
      return { status: 'superseded' };
    }
    if (!committed) {
      return { status: 'failed', reason: 'mount' };
    }

    // The mount starts at the reference; a pane that kept its slice in place
    // still has to turn to it.
    const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
    if (viewport && attempt(() => viewport.isReferenceViewable(reference, WITH_NAVIGATION))) {
      showReference(viewportGridService, viewportId, viewport, reference, points);
    }
    return { status: 'opened', viewportId };
  }

  return {
    navigate,
    /** Gives up a navigation that waits for its pane. */
    cancel() {
      pending?.abort();
      pending = undefined;
    },
  };
}
