import React, { createContext, useContext, useSyncExternalStore } from 'react';
import type { CineService } from '@ohif/core';

type CineContextValue = [ReturnType<CineService['getState']>, CineService];

export const CineContext = createContext<CineContextValue | null>(null);

export default function CineProvider({
  children,
  service,
}: {
  children: React.ReactNode;
  service: CineService;
}) {
  const state = useSyncExternalStore(service.subscribeToState, service.getState);
  return <CineContext.Provider value={[state, service]}>{children}</CineContext.Provider>;
}

export const useCine = () => useContext(CineContext);
