import React, { createContext, useContext, useSyncExternalStore, ReactNode } from 'react';

import type { ViewportGridService } from '@ohif/core';

type GridContext = [AppTypes.ViewportGrid.State, ViewportGridService];
export const ViewportGridContext = createContext<GridContext | null>(null);

interface ViewportGridProviderProps {
  children: ReactNode;
  service: ViewportGridService;
}

/**
 * Gives the state of the viewport grid to React. The state lives in the
 * service, which changes it synchronously, so `getState()` after a change of
 * the grid reads the change, in an event handler as in a component.
 */
export function ViewportGridProvider({ children, service }: ViewportGridProviderProps) {
  const viewportGridState = useSyncExternalStore(
    service.subscribeToState,
    service.getState,
    service.getState
  );

  return (
    <ViewportGridContext.Provider value={[viewportGridState, service]}>
      {children}
    </ViewportGridContext.Provider>
  );
}

export function useViewportGrid(): GridContext {
  const grid = useContext(ViewportGridContext);
  if (!grid) {
    throw new Error('useViewportGrid requires a ViewportGridProvider');
  }
  return grid;
}
