import { useCallback, useSyncExternalStore } from 'react';
import { metaData } from '@cornerstonejs/core';
import { useSystem } from '@ohif/core';
import { getAssignedSeries } from '../utils/getAssignedSeries';

export function useAssignedPet() {
  const { servicesManager } = useSystem();
  return useSyncExternalStore(servicesManager.services.viewportGridService.subscribeToState, () =>
    getAssignedSeries(servicesManager.services, 'PT')
  );
}

/** Changing SUV metadata keeps the display set identity. Subscribe to the unit separately. */
export function usePetUnit(displaySet: AppTypes.DisplaySet | undefined): 'SUV' | 'native' {
  const { servicesManager } = useSystem();
  const { displaySetService: service } = servicesManager.services;
  const subscribe = useCallback(
    (notify: () => void) =>
      service.subscribe(service.EVENTS.DISPLAY_SET_UPDATED, notify).unsubscribe,
    [service]
  );
  return useSyncExternalStore(subscribe, () => {
    const imageId = displaySet?.imageIds?.[0];
    const scale = imageId && metaData.get('scalingModule', imageId)?.suvbw;
    return Number.isFinite(scale) && scale > 0 ? 'SUV' : 'native';
  });
}
