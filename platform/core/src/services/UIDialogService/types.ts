import type { ComponentType } from 'react';

/** What `uiDialogService.show` takes. ui-next's ManagedDialog renders it. */
export interface DialogOptions {
  id: string;
  isOpen?: boolean;
  title?: string;
  description?: string;
  content: ComponentType<{ hide?: () => void }>;
  contentProps?: Record<string, unknown>;
  isDraggable?: boolean;
  modal?: boolean;
  shouldCloseOnEsc?: boolean;
  shouldCloseOnOverlayClick?: boolean;
  defaultPosition?: { x: number; y: number };
  onClose?: (id: string) => void;
  unstyled?: boolean;
  showOverlay?: boolean;
  containerClassName?: string;
}
