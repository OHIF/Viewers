import { useSyncExternalStore } from 'react';
import { useSystem } from '../contextProviders/SystemProvider';
import { useDisplaySets } from './useDisplaySets';

/** Mounted layers of the active pane, in rendering order. */
export default function useActiveViewportDisplaySets() {
  const { servicesManager } = useSystem();
  const { viewportGridService: grid } = servicesManager.services;
  const { viewports, activeViewportId } = useSyncExternalStore(
    grid.subscribeToState,
    grid.getState
  );
  const catalog = useDisplaySets();
  const ids = viewports.get(activeViewportId)?.displaySetInstanceUIDs ?? [];
  return ids.map(id => catalog.find(row => row.displaySetInstanceUID === id)).filter(Boolean);
}
