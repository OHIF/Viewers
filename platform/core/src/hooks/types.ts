import { ButtonProps } from '../types';

export interface ToolbarButtonActions {
  // Lock/Unlock actions
  lockItem: (itemId: string, viewportId?: string) => void;
  unlockItem: (itemId: string, viewportId?: string) => void;
  toggleLock: (itemId: string, viewportId?: string) => void;
  isItemLocked: (itemId: string, viewportId?: string) => boolean;

  // Visibility actions
  showItem: (itemId: string, viewportId?: string) => void;
  hideItem: (itemId: string, viewportId?: string) => void;
  toggleVisibility: (itemId: string, viewportId?: string) => void;
  isItemVisible: (itemId: string, viewportId?: string) => boolean;

  // Open/Close actions (for menus)
  openItem: (itemId: string, viewportId?: string) => void;
  closeItem: (itemId: string, viewportId?: string) => void;
  closeAllItems: (viewportId?: string) => void;
  isItemOpen: (itemId: string, viewportId?: string) => boolean;

  // Evaluation
  evaluateButtonForViewport: (itemId: string, viewportId?: string) => any;
}

export type ToolbarButtonType = {
  id: string;
  Component: React.ComponentType<any>;
  componentProps: {
    id: string;
    buttonSection?: string;
  } & Omit<ButtonProps, 'buttonSection'> &
    Record<string, unknown>;
};
export interface ToolbarHookReturn extends ToolbarButtonActions {
  toolbarButtons: ToolbarButtonType[]; // The display representation of toolbar buttons
  onInteraction: (args: any) => void;
}
