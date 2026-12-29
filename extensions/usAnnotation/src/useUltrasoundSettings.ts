import { useCallback, useSyncExternalStore } from 'react';
import { useSystem } from '@ohif/core';
import { UltrasoundPleuraBLineTool } from '@cornerstonejs/tools';

const listeners = new Set<() => void>();

/** The tool has imperative setters with no change event. Keep the tool as the source of truth. */
export function notifyUltrasoundSettingsChanged() {
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUltrasoundSettings() {
  const { servicesManager } = useSystem();
  const {
    viewportGridService: grid,
    cornerstoneViewportService: viewports,
    toolGroupService,
  } = servicesManager.services as AppTypes.Services;
  const subscribeToPane = useCallback(
    (listener: () => void) => {
      const active = grid.subscribe(grid.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED, listener);
      const data = viewports.subscribe(viewports.EVENTS.VIEWPORT_DATA_CHANGED, listener);
      return () => {
        active.unsubscribe();
        data.unsubscribe();
      };
    },
    [grid, viewports]
  );

  const tool = useSyncExternalStore(subscribeToPane, () => {
    const id = grid.getActiveViewportId();
    if (!viewports.getCornerstoneViewport(id)) {
      return;
    }
    const group = toolGroupService.getToolGroupForViewport(id);
    return group?.getToolInstances()[UltrasoundPleuraBLineTool.toolName] as
      | UltrasoundPleuraBLineTool
      | undefined;
  });

  const annotationType = useSyncExternalStore(
    subscribe,
    () =>
      tool?.getActiveAnnotationType() ?? UltrasoundPleuraBLineTool.USPleuraBLineAnnotationType.BLINE
  );
  const depthGuide = useSyncExternalStore(subscribe, () =>
    Boolean(tool?.configuration.drawDepthGuide)
  );
  const showOverlay = useSyncExternalStore(subscribe, () =>
    Boolean(tool?.configuration.showFanAnnotations)
  );
  return { annotationType, depthGuide, showOverlay };
}
