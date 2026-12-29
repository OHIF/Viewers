import React, { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { UIViewportDialogService } from '@ohif/core';

type ViewportDialog = NonNullable<ReturnType<UIViewportDialogService['getState']>>;

/** The shown prompt over these defaults. No pane matches it when none is shown. */
type ViewportDialogState = Partial<ViewportDialog> & { onDismiss: () => void };

const DEFAULT_STATE: ViewportDialogState = {
  message: undefined,
  type: 'info', // "error" | "warning" | "info" | "success"
  actions: undefined, // array of { type, text, value }
  onSubmit: () => {
    console.log('btn value?');
  },
  onOutsideClick: () => {
    console.warn('default: onOutsideClick');
  },
  onDismiss: () => {
    console.log('dismiss? -1');
  },
  onKeyPress: () => {
    console.log('key pressed?');
  },
};

type ViewportDialogContextValue = [
  ViewportDialogState,
  Pick<UIViewportDialogService, 'show' | 'hide'>,
];

const ViewportDialogContext = createContext<ViewportDialogContextValue | null>(null);
const { Provider } = ViewportDialogContext;

export const useViewportDialog = () => useContext(ViewportDialogContext);

/**
 * Gives the service's viewport prompt to the panes; the pane whose id matches
 * shows it. The prompt lives in the service, which replaces it whole and clears
 * it on mode exit, so a pane never shows a handler of an earlier prompt.
 */
const ViewportDialogProvider = ({
  children,
  service,
}: {
  children: ReactNode;
  service: UIViewportDialogService;
}) => {
  const dialog = useSyncExternalStore(service.subscribeToState, service.getState, service.getState);
  const state: ViewportDialogState = dialog ? { ...DEFAULT_STATE, ...dialog } : DEFAULT_STATE;

  return (
    <Provider value={[state, { show: service.show, hide: service.hide }]}>{children}</Provider>
  );
};

export default ViewportDialogProvider;
