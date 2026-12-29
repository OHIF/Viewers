import { useCallback, useSyncExternalStore } from 'react';
import { Enums, eventTarget } from '@cornerstonejs/core';
import { useSystem } from '@ohif/core';
import { getAssignedSeries } from '../utils/getAssignedSeries';
import { getDisplaySetVolume, getPetUnit, type PetUnit } from '../utils/petVolume';

export function useAssignedPet() {
  const { servicesManager } = useSystem();
  return useSyncExternalStore(servicesManager.services.viewportGridService.subscribeToState, () =>
    getAssignedSeries(servicesManager.services, 'PT')
  );
}

/**
 * The unit of the pixels of a PET, as a threshold on it reads them. Changing SUV
 * metadata keeps the display set identity. Subscribe to the unit separately.
 */
export function usePetUnit(displaySet: AppTypes.DisplaySet | undefined): PetUnit {
  const { servicesManager } = useSystem();
  const { displaySetService: service } = servicesManager.services;
  const subscribe = useCallback(
    (notify: () => void) => {
      let active = true;
      // The viewport service evicts the pixels of the old metadata on the same event, maybe
      // after this. Read before that, the unit would stay the old one until the load ends.
      const notifyOnceEvicted = () => queueMicrotask(() => active && notify());
      const { IMAGE_VOLUME_LOADING_COMPLETED } = Enums.Events;
      const { unsubscribe } = service.subscribe(
        service.EVENTS.DISPLAY_SET_UPDATED,
        notifyOnceEvicted
      );
      eventTarget.addEventListener(IMAGE_VOLUME_LOADING_COMPLETED, notify);
      return () => {
        active = false;
        unsubscribe();
        eventTarget.removeEventListener(IMAGE_VOLUME_LOADING_COMPLETED, notify);
      };
    },
    [service]
  );
  return useSyncExternalStore(subscribe, () =>
    getPetUnit(displaySet?.imageIds, getDisplaySetVolume(displaySet))
  );
}
