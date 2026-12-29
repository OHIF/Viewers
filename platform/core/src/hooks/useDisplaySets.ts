import { useCallback, useSyncExternalStore } from 'react';
import { useSystem } from '../contextProviders/SystemProvider';

/** All active rows in the viewer's catalog, including non-image display sets. */
export function useDisplaySets() {
  const { servicesManager } = useSystem();
  const { displaySetService: service } = servicesManager.services;
  const subscribe = useCallback(
    (notify: () => void) => {
      const { EVENTS } = service;
      const subscriptions = [
        service.subscribe(EVENTS.DISPLAY_SETS_CHANGED, notify),
        service.subscribe(EVENTS.DISPLAY_SETS_ADDED, notify),
        service.subscribe(EVENTS.DISPLAY_SET_UPDATED, notify),
      ];
      return () => subscriptions.forEach(subscription => subscription.unsubscribe());
    },
    [service]
  );

  return useSyncExternalStore(subscribe, () => service.getActiveDisplaySets());
}
