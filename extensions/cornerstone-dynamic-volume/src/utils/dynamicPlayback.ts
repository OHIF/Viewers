import { Enums, eventTarget } from '@cornerstonejs/core';

import {
  getDynamicVolume,
  getMissingDimensionGroups,
  paneShows,
  whenDynamicVolumeLoaded,
} from './dynamicVolume';

/** The playbacks that wait for their 4D series to load, by the services of their viewer. */
const waitingPlaybacks = new WeakMap<AppTypes.ServicesManager, Set<AbortController>>();

function waitingPlaybacksOf(servicesManager: AppTypes.ServicesManager): Set<AbortController> {
  let waiting = waitingPlaybacks.get(servicesManager);
  if (!waiting) {
    waiting = new Set();
    waitingPlaybacks.set(servicesManager, waiting);
  }
  return waiting;
}

/**
 * Start cine once the whole series is available. Loading order should never
 * choose a dimension group. An explicit group change or manual play takes
 * over, and so does the mode exit of the viewer (`cancelDynamicPlayback`).
 */
export async function playDynamicVolumeWhenLoaded({
  servicesManager,
  displaySet,
  frameRate,
}: {
  servicesManager: AppTypes.ServicesManager;
  displaySet: AppTypes.DisplaySet;
  frameRate: number;
}): Promise<boolean> {
  const { cineService, viewportGridService } = servicesManager.services;
  const volume = getDynamicVolume(displaySet);
  const isPlaying = () =>
    Object.values(cineService.getState().cines ?? {}).some(cine => cine.isPlaying);
  if (!volume || isPlaying()) {
    return false;
  }

  const request = new AbortController();
  const onCine = ({ isPlaying: playing }: { isPlaying?: boolean }) => {
    if (playing) {
      request.abort();
    }
  };
  const onGroupChanged = (event: Event) => {
    if ((event as CustomEvent<{ volumeId: string }>).detail?.volumeId === volume.volumeId) {
      request.abort();
    }
  };

  const { unsubscribe } = cineService.subscribe(cineService.EVENTS.CINE_STATE_CHANGED, onCine);
  const changed = Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED;
  eventTarget.addEventListener(changed, onGroupChanged);
  const waiting = waitingPlaybacksOf(servicesManager);
  waiting.add(request);
  try {
    await whenDynamicVolumeLoaded(volume, request.signal);
  } finally {
    waiting.delete(request);
    eventTarget.removeEventListener(changed, onGroupChanged);
    unsubscribe();
  }

  if (request.signal.aborted) {
    return false;
  }
  const activeViewportId = viewportGridService.getActiveViewportId();
  const assignment = activeViewportId
    ? viewportGridService.getState().viewports.get(activeViewportId)?.assignment
    : undefined;
  if (
    isPlaying() ||
    getDynamicVolume(displaySet) !== volume ||
    getMissingDimensionGroups(volume).length ||
    !paneShows(assignment, displaySet.displaySetInstanceUID)
  ) {
    return false;
  }
  cineService.setIsCineEnabled(true);
  cineService.setCine({ id: activeViewportId, isPlaying: true, frameRate });
  return true;
}

/**
 * Cancels, at the mode exit of a viewer, the playbacks of that viewer that
 * wait for their 4D series to load; those of another viewer go on.
 */
export function cancelDynamicPlayback(servicesManager: AppTypes.ServicesManager): void {
  const waiting = waitingPlaybacks.get(servicesManager);
  waiting?.forEach(request => request.abort());
  waiting?.clear();
}
