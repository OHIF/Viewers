import type { KeyboardEvent } from 'react';

/** A button of a viewport prompt. `onSubmit` receives its value. */
export interface ViewportDialogAction {
  id?: string;
  /** OHIF's dialog styles `secondary` apart from the others. */
  type?: string;
  text: string;
  value: unknown;
  size?: 'sm' | 'md';
}

/** What `uiViewportDialogService.show` takes. */
export interface ViewportDialogOptions {
  /** The pane that shows the prompt. */
  viewportId: string;
  /** Names the prompt for a custom renderer. */
  id?: string;
  type?: 'error' | 'warning' | 'info' | 'success';
  /**
   * Passed as is to the pane's `ui.notificationComponent`. OHIF's
   * ViewportDialog renders it as a React node.
   */
  message: unknown;
  actions?: ViewportDialogAction[];
  /** Receives the value of the chosen action. */
  onSubmit?: (value: unknown) => void;
  onOutsideClick?: () => void;
  onKeyPress?: (event: KeyboardEvent) => void;
}

/**
 * The prompt a pane shows. Every option is present, unset ones as undefined,
 * so a prompt never inherits a handler or an action of the one before it.
 */
export type ViewportDialog = {
  [K in keyof ViewportDialogOptions]-?: ViewportDialogOptions[K] | undefined;
};

/** What a custom viewport dialog provider lends to `uiViewportDialogService`. */
export interface ViewportDialogImplementation {
  show: (dialog: ViewportDialog) => void;
  hide: () => void;
}
