import { useSyncExternalStore } from 'react';
import { useSystem } from '@ohif/core';
import { useViewportGrid } from '@ohif/ui-next';

/**
 * Controls act on the committed scene. A pending grid assignment can belong to
 * a different series, or still be waiting for a layer to load.
 */
export function useViewportDisplaySets(viewportId?: string) {
  const { servicesManager } = useSystem();
  const { cornerstoneViewportService: service, displaySetService } = servicesManager.services;
  const [{ activeViewportId }] = useViewportGrid();
  const id = viewportId ?? activeViewportId;
  const committed = useSyncExternalStore(
    notify =>
      service.subscribe(service.EVENTS.VIEWPORT_STATE_CHANGED, (event: { viewportId: string }) => {
        if (event.viewportId === id) {
          notify();
        }
      }).unsubscribe,
    () => service.getViewportState(id)?.committed
  );
  return readScene(service, displaySetService, id, committed);
}

// A viewport id outlives its engine object. Reading both the object and its
// display sets from the same commit keeps compiled React consumers current.
function readScene(
  service: AppTypes.CornerstoneViewportService,
  catalog: AppTypes.DisplaySetService,
  viewportId: string,
  committed: ReturnType<AppTypes.CornerstoneViewportService['getViewportState']>['committed']
) {
  const viewport = committed ? service.getCornerstoneViewport(viewportId) : null;
  const viewportDisplaySets = (committed?.displaySetIds ?? [])
    .map(uid => catalog.getDisplaySetByUID(uid))
    .filter(Boolean);
  const [backgroundDisplaySet, ...foregroundDisplaySets] = viewportDisplaySets;
  return { viewport, viewportDisplaySets, backgroundDisplaySet, foregroundDisplaySets };
}
