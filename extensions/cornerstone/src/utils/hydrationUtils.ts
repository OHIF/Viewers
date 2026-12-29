import type { Types } from '@ohif/core';
import { DERIVED_OVERLAY_MODALITIES, isDisplaySetOverlayable } from './isDisplaySetOverlayable';
import { isAutoHydrateViewportType } from './autoHydrateViewportTypes';
import { getViewportAdapter } from '../services/ViewportService/adapter';

/**
 * After SEG hydration we must refresh every viewport that shows the referenced volume so
 * presentations (including segmentation) apply to all MPR/3D tiles. Hanging-protocol matching
 * can return only the active viewport when protocol definitions omit viewportId (e.g. 3D four-up)
 * or when layout state diverges from the protocol; this merges in all grid panes that already
 * list that volume in `displaySetInstanceUIDs`, plus every pane whose background the derived
 * display set may be drawn over (`isDisplaySetOverlayable`, i.e. same frame of reference).
 *
 * The frame-of-reference merge is what makes hydration mean "show it wherever it logically
 * belongs" rather than "show it where the exact referenced UID happens to be hung": a pane built
 * from a different display set of the same data (a multi-frame split, a reconstruction) is a
 * legitimate place to show the segmentation, and the segmentation presentation store is keyed by
 * frame of reference so the lookup in those panes resolves.
 */
function mergeMatchingViewports(
  hangingProtocolUpdates: Types.HangingProtocol.ViewportUpdate[] | null | undefined,
  volumeUid: string | undefined,
  viewports: AppTypes.ViewportGrid.Viewports,
  isEligiblePane?: (viewport: AppTypes.ViewportGrid.Viewport) => boolean
): Types.HangingProtocol.ViewportUpdate[] {
  if (!volumeUid && !isEligiblePane) {
    return (hangingProtocolUpdates ?? []) as Types.HangingProtocol.ViewportUpdate[];
  }

  const byId = new Map<string, Types.HangingProtocol.ViewportUpdate>();

  const add = (viewportId: string, uids: string[]) => {
    if (!viewportId || !uids?.length) {
      return;
    }
    byId.set(viewportId, { viewportId, displaySetInstanceUIDs: uids });
  };

  if (Array.isArray(hangingProtocolUpdates)) {
    for (const entry of hangingProtocolUpdates) {
      const vid = entry.viewportId ?? entry.viewportOptions?.viewportId;
      if (vid) {
        add(vid, entry.displaySetInstanceUIDs?.length ? entry.displaySetInstanceUIDs : [volumeUid]);
      }
    }
  }

  viewports.forEach(vp => {
    // The hanging-protocol pass ran first and is authoritative for the panes it names - it is the
    // one that knows the referenced display set has to be *loaded* into the hydration target,
    // whose current display sets are exactly what hydration is replacing. Overwriting its entry
    // with the pane's existing UIDs would discard that instruction.
    if (byId.has(vp.viewportId)) {
      return;
    }

    const uids = vp.displaySetInstanceUIDs || [];

    // Only exact displaySetInstanceUID matches force the referenced volume onto the pane; a pane
    // that merely shares the frame of reference keeps the display sets it already has (forcing a
    // different UID onto a volume viewport can leave it blank).
    if (volumeUid && uids.includes(volumeUid)) {
      add(vp.viewportId, [volumeUid]);
      return;
    }

    if (isEligiblePane?.(vp)) {
      add(vp.viewportId, uids);
    }
  });

  const merged = Array.from(byId.values());

  if (
    merged.length === 0 &&
    Array.isArray(hangingProtocolUpdates) &&
    hangingProtocolUpdates.length > 0
  ) {
    return hangingProtocolUpdates;
  }

  return merged;
}

/**
 * Builds a predicate saying whether a grid pane is a standard place to show the given derived
 * display set: its background must be something the segmentation can be drawn over, and its
 * viewport type must be one automatic hydration is allowed into.
 *
 * Returns undefined when there is no derived display set to reason about, so callers fall back to
 * exact-UID matching alone.
 */
function makeEligiblePanePredicate({
  derivedDisplaySetInstanceUID,
  servicesManager,
}: {
  derivedDisplaySetInstanceUID?: string;
  servicesManager: AppTypes.ServicesManager;
}) {
  const { displaySetService, customizationService } = servicesManager.services;

  const derivedDisplaySet = derivedDisplaySetInstanceUID
    ? displaySetService.getDisplaySetByUID(derivedDisplaySetInstanceUID)
    : undefined;

  if (!derivedDisplaySet) {
    return undefined;
  }

  return (viewport: AppTypes.ViewportGrid.Viewport) => {
    if (
      !isAutoHydrateViewportType({
        viewportType: viewport?.viewportOptions?.viewportType,
        customizationService,
      })
    ) {
      return false;
    }

    const backgroundUid = (viewport?.displaySetInstanceUIDs || []).find(uid => {
      const ds = displaySetService.getDisplaySetByUID(uid);
      return ds && !ds.isOverlayDisplaySet;
    });

    if (!backgroundUid) {
      return false;
    }

    return isDisplaySetOverlayable({
      displaySet: derivedDisplaySet,
      backgroundDisplaySet: displaySetService.getDisplaySetByUID(backgroundUid),
    });
  };
}

function getUpdatedViewportsForSegmentation({
  viewportId,
  servicesManager,
  displaySetInstanceUIDs,
  derivedDisplaySetInstanceUID,
}: withAppTypes) {
  const { hangingProtocolService, viewportGridService } = servicesManager.services;

  const { isHangingProtocolLayout, viewports } = viewportGridService.getState();

  const isEligiblePane = makeEligiblePanePredicate({
    derivedDisplaySetInstanceUID: derivedDisplaySetInstanceUID as string | undefined,
    servicesManager,
  });

  // The target viewport may be gone (the layout changed while the hydration prompt was open, and
  // promptHydrationDialog resolves after a user click and a setTimeout) or may never have existed
  // (hydration driven from the study panel with nothing showing the referenced series). Hydration
  // is a statement about the display set, not about a viewport, so a missing one is not fatal -
  // fall through to eligibility matching instead of dereferencing it.
  const viewport = getTargetViewport({ viewportId, viewportGridService });
  const targetViewportId = viewport?.viewportOptions?.viewportId;

  const updatedViewports = targetViewportId
    ? hangingProtocolService.getViewportsRequireUpdate(
        targetViewportId,
        displaySetInstanceUIDs[0],
        isHangingProtocolLayout
      )
    : null;

  if (!isHangingProtocolLayout) {
    // Outside a hanging protocol layout the protocol match is authoritative when there is one;
    // eligibility matching only fills in when there was nothing to match against.
    if (updatedViewports?.length) {
      return updatedViewports;
    }

    return mergeMatchingViewports(null, undefined, viewports, isEligiblePane);
  }

  if (updatedViewports == null && !isEligiblePane) {
    return updatedViewports;
  }

  return mergeMatchingViewports(
    updatedViewports,
    displaySetInstanceUIDs[0],
    viewports,
    isEligiblePane
  );
}

const getTargetViewport = ({ viewportId, viewportGridService }) => {
  const { viewports, activeViewportId } = viewportGridService.getState();
  const targetViewportId = viewportId || activeViewportId;

  const viewport = viewports.get(targetViewportId);

  return viewport;
};

/**
 * The display set a viewport draws its overlays on: the first one that is not an overlay itself.
 */
function getViewportBackgroundDisplaySet({
  viewportId,
  servicesManager,
}: {
  viewportId: string;
  servicesManager: AppTypes.ServicesManager;
}) {
  const { displaySetService, viewportGridService } = servicesManager.services;
  const uids = viewportGridService.getDisplaySetsUIDsForViewport(viewportId) || [];

  return uids
    .map(uid => displaySetService.getDisplaySetByUID(uid))
    .find(displaySet => displaySet && !displaySet.isOverlayDisplaySet);
}

/**
 * Whether a SEG or RTSTRUCT should be added as a layer of a viewport instead of replacing what
 * the viewport shows.
 *
 * That is the case when the viewport shows another series in the overlay's frame of reference
 * that can carry it, for example a second reconstruction of the same CT, and measurements are
 * drawn on that series, such as the annotations of a DICOM SR: replacing the series would hide
 * them. Otherwise (no measurements on the series, the series the overlay was made on, or a
 * series the overlay does not fit) the usual preview and hydration apply.
 */
function shouldAddDerivedDisplaySetAsLayer({
  viewportId,
  displaySetInstanceUID,
  servicesManager,
}: {
  viewportId: string;
  displaySetInstanceUID: string;
  servicesManager: AppTypes.ServicesManager;
}): boolean {
  const { displaySetService, viewportGridService, customizationService, measurementService } =
    servicesManager.services;

  const displaySet = displaySetInstanceUID
    ? displaySetService.getDisplaySetByUID(displaySetInstanceUID)
    : undefined;

  if (!viewportId || !DERIVED_OVERLAY_MODALITIES.includes(displaySet?.Modality)) {
    return false;
  }

  const viewport = viewportGridService.getState().viewports.get(viewportId);
  const uids = viewport?.displaySetInstanceUIDs || [];

  if (
    uids.includes(displaySetInstanceUID) ||
    !isAutoHydrateViewportType({
      viewportType: viewport?.viewportOptions?.viewportType,
      customizationService,
    })
  ) {
    return false;
  }

  const backgroundDisplaySet = getViewportBackgroundDisplaySet({ viewportId, servicesManager });

  if (
    !backgroundDisplaySet ||
    backgroundDisplaySet.displaySetInstanceUID === displaySet.referencedDisplaySetInstanceUID
  ) {
    return false;
  }

  const hasMeasurementsOnBackground = measurementService
    .getMeasurements()
    .some(measurement => measurement.referenceSeriesUID === backgroundDisplaySet.SeriesInstanceUID);

  return (
    hasMeasurementsOnBackground && isDisplaySetOverlayable({ displaySet, backgroundDisplaySet })
  );
}

/**
 * The viewport update that shows `backgroundDisplaySetInstanceUID` in a viewport without losing
 * the SEG and RTSTRUCT display sets that can be drawn over it:
 *
 *  - the ones the viewport shows as layers, which are kept as layers, and
 *  - the hydrated ones, which the segmentation presentation store puts back on any series in
 *    their frame of reference (see `getViewportPresentations`), unless the site turned that off
 *    for volume viewports (`cornerstone.segmentation.autoHydrateViewportTypes`).
 *
 * A segmentation made on another series can only be drawn over this one in a volume viewport,
 * so the viewport becomes a volume when one of them is made on another series, the way the
 * "Add as Layer" action does it. Otherwise the update only sets the display set, as before.
 */
function getViewportUpdateKeepingDerivedOverlays({
  viewportId,
  backgroundDisplaySetInstanceUID,
  servicesManager,
}: {
  viewportId: string;
  backgroundDisplaySetInstanceUID: string;
  servicesManager: AppTypes.ServicesManager;
}) {
  const {
    displaySetService,
    viewportGridService,
    cornerstoneViewportService,
    customizationService,
  } = servicesManager.services;

  const plainUpdate = {
    viewportId,
    displaySetInstanceUIDs: [backgroundDisplaySetInstanceUID],
  };

  const backgroundDisplaySet = displaySetService.getDisplaySetByUID(
    backgroundDisplaySetInstanceUID
  );

  if (!backgroundDisplaySet) {
    return plainUpdate;
  }

  const canBeDrawnOverBackground = displaySet =>
    displaySet?.isOverlayDisplaySet &&
    DERIVED_OVERLAY_MODALITIES.includes(displaySet.Modality) &&
    isDisplaySetOverlayable({ displaySet, backgroundDisplaySet });

  const layerUIDs = (viewportGridService.getDisplaySetsUIDsForViewport(viewportId) || []).filter(
    uid => canBeDrawnOverBackground(displaySetService.getDisplaySetByUID(uid))
  );

  const isMadeOnAnotherSeries = displaySet =>
    displaySet.referencedDisplaySetInstanceUID !== backgroundDisplaySetInstanceUID;

  const needsVolume =
    layerUIDs.some(uid => isMadeOnAnotherSeries(displaySetService.getDisplaySetByUID(uid))) ||
    (isAutoHydrateViewportType({ viewportType: 'volume', customizationService }) &&
      displaySetService
        .getActiveDisplaySets()
        .some(
          displaySet =>
            displaySet.isHydrated &&
            canBeDrawnOverBackground(displaySet) &&
            isMadeOnAnotherSeries(displaySet)
        ));

  if (!layerUIDs.length && !needsVolume) {
    return plainUpdate;
  }

  const displaySetInstanceUIDs = [backgroundDisplaySetInstanceUID, ...layerUIDs];
  const viewportOptions = viewportGridService.getState().viewports.get(viewportId)?.viewportOptions;

  /**
   * The viewport may have no viewport info yet (an SR preview is shown in it while the SR
   * hydrates), so the orientation is only read from one that has it.
   */
  const orientation =
    viewportOptions?.orientation ??
    cornerstoneViewportService.getViewportInfo(viewportId)?.getOrientation();

  return {
    viewportId,
    displaySetInstanceUIDs,
    viewportOptions: {
      ...viewportOptions,
      viewportType: needsVolume ? 'volume' : (viewportOptions?.viewportType ?? 'stack'),
      ...(orientation ? { orientation } : {}),
    },
    displaySetOptions: displaySetInstanceUIDs.map(() => ({})),
  };
}

/**
 * The display sets to store a stack position under, so that the viewport reads it back after
 * `viewportUpdate`. Positions are looked up by all the display sets a viewport shows, so a stack
 * that keeps an overlay does not read the position stored for its background alone. A volume does
 * not take a stack position; it keeps being stored for the background.
 */
function getDisplaySetInstanceUIDsForStoredPosition({
  displaySetInstanceUIDs,
  viewportOptions,
}: {
  displaySetInstanceUIDs: string[];
  viewportOptions?: { viewportType?: string };
}): string[] {
  return viewportOptions?.viewportType === 'volume'
    ? displaySetInstanceUIDs.slice(0, 1)
    : displaySetInstanceUIDs;
}

/** The jumps waiting for a volume, by viewport: only the latest one of a viewport counts. */
const pendingJumps = new Map<string, () => void>();

/**
 * Applies `viewportUpdate` and, when it shows a volume, moves the volume to a measurement.
 *
 * A volume does not take a stack position, so it has to be moved. The grid takes the update at
 * once, but the viewport is replaced later, once the volume is mounted, and a jump before that only
 * moves the outgoing viewport. So the jump waits for the volume, unless it is already mounted.
 */
function applyViewportUpdateAndJumpToMeasurement({
  viewportUpdate,
  measurementUID,
  applyUpdate,
  servicesManager,
}: {
  viewportUpdate: {
    viewportId: string;
    displaySetInstanceUIDs: string[];
    viewportOptions?: { viewportType?: string };
  };
  measurementUID?: string;
  applyUpdate: () => void;
  servicesManager: AppTypes.ServicesManager;
}) {
  const { viewportGridService, cornerstoneViewportService, measurementService } =
    servicesManager.services;
  const { viewportId, displaySetInstanceUIDs, viewportOptions } = viewportUpdate;

  const isWaiting = pendingJumps.has(viewportId);
  pendingJumps.get(viewportId)?.();

  if (viewportOptions?.viewportType !== 'volume' || !measurementUID) {
    applyUpdate();
    return;
  }

  const isInGrid = () => {
    const uids = viewportGridService.getDisplaySetsUIDsForViewport(viewportId) || [];
    return (
      uids.length === displaySetInstanceUIDs.length &&
      displaySetInstanceUIDs.every((uid, index) => uids[index] === uid)
    );
  };

  const isMounted = () => {
    const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
    return !!viewport && getViewportAdapter(viewport).isVolumeMounted(displaySetInstanceUIDs[0]);
  };

  /** While another update is waiting for its volume, this one has to wait for it too. */
  if (!isWaiting && isInGrid() && isMounted()) {
    applyUpdate();
    measurementService.jumpToMeasurement(viewportId, measurementUID);
    return;
  }

  const volumesSubscription = cornerstoneViewportService.subscribe(
    cornerstoneViewportService.EVENTS.VIEWPORT_VOLUMES_CHANGED,
    ({ viewportInfo }) => {
      if (viewportInfo.getViewportId() !== viewportId) {
        return;
      }

      /** Something else was put in the viewport before the volume was mounted. */
      if (!isInGrid()) {
        cancel();
        return;
      }

      /** An earlier volume can finish mounting after this update was applied. */
      if (!isMounted()) {
        return;
      }

      cancel();
      measurementService.jumpToMeasurement(viewportId, measurementUID);
    }
  );

  /** A removed viewport never mounts the volume. */
  const gridSubscription = viewportGridService.subscribe(
    viewportGridService.EVENTS.GRID_STATE_CHANGED,
    () => {
      if (!viewportGridService.getState().viewports.has(viewportId)) {
        cancel();
      }
    }
  );

  const cancel = () => {
    volumesSubscription.unsubscribe();
    gridSubscription.unsubscribe();
    pendingJumps.delete(viewportId);
  };
  pendingJumps.set(viewportId, cancel);

  applyUpdate();
}

export {
  applyViewportUpdateAndJumpToMeasurement,
  getUpdatedViewportsForSegmentation,
  shouldAddDerivedDisplaySetAsLayer,
  getViewportUpdateKeepingDerivedOverlays,
  getDisplaySetInstanceUIDsForStoredPosition,
};
