import React, { useState, createContext, useContext, useEffect, useRef } from 'react';
import { useServiceComponent } from './useServiceComponent';
import ManagedDialog, { ManagedDialogProps, ManagedDialogRef } from './ManagedDialog';

interface DialogContextType {
  show: (options: ManagedDialogProps) => string;
  hide: (id: string) => void;
  hideAll: () => void;
  isEmpty: () => boolean;
  updatePosition: (id: string, position: { x: number; y: number }) => void;
}

interface DialogService {
  /** Returns the release of the binding, which the provider calls on unmount. */
  setServiceImplementation: (implementation: DialogContextType) => (() => void) | void;
  subscribeToCustomComponent?: (notify: () => void) => () => void;
  getCustomComponent?: () => React.ComponentType<ManagedDialogProps> | null;
}

interface DialogProviderProps {
  children: React.ReactNode;
  dialog?: React.ComponentType<ManagedDialogProps>;
  service?: DialogService | null;
}

const DialogContext = createContext<DialogContextType | null>(null);

export const useDialog = () => {
  const context = useContext(DialogContext);
  if (!context) {
    throw new Error('useDialog must be used within a DialogProvider');
  }
  return context;
};

const DialogProvider: React.FC<DialogProviderProps> = ({
  children,
  dialog: DialogComponent = ManagedDialog,
  service = null,
}) => {
  const [dialogs, setDialogs] = useState<(ManagedDialogProps & { id: string })[]>([]);
  const dialogRefs = useRef<Map<string, ManagedDialogRef>>(new Map());
  // The ids of the shown dialogs as of the last call: `isEmpty` is right
  // straight after `show` or `hide`, before the next render.
  const shownIds = useRef<string[]>([]);

  const show = (options: ManagedDialogProps) => {
    const id = options.id;
    shownIds.current = [...shownIds.current, id];
    setDialogs(prev => [...prev, { ...options, id }]);
    return id;
  };

  const hide = (id: string) => {
    shownIds.current = shownIds.current.filter(shownId => shownId !== id);
    setDialogs(prev => prev.filter(dialog => dialog.id !== id));
    dialogRefs.current.delete(id);
  };

  const hideAll = () => {
    shownIds.current = [];
    setDialogs([]);
    dialogRefs.current.clear();
  };

  const isEmpty = () => shownIds.current.length === 0;

  const updatePosition = (id: string, position: { x: number; y: number }) => {
    const dialogRef = dialogRefs.current.get(id);
    if (dialogRef) {
      dialogRef.updatePosition(position);
    }
  };

  const contextValue = {
    show,
    hide,
    hideAll,
    isEmpty,
    updatePosition,
  };

  // The service keeps one binding while this provider is mounted, so a dialog
  // that mounts never finds it unbound. The binding reaches the handlers of the
  // last render, and its release on unmount leaves a newer binding alone.
  const latest = useRef(contextValue);
  useEffect(() => {
    latest.current = contextValue;
  });
  useEffect(
    () =>
      service?.setServiceImplementation({
        show: options => latest.current.show(options),
        hide: id => latest.current.hide(id),
        hideAll: () => latest.current.hideAll(),
        isEmpty: () => latest.current.isEmpty(),
        updatePosition: (id, position) => latest.current.updatePosition(id, position),
      }),
    [service]
  );

  const CustomDialog = useServiceComponent(service);
  const RenderedDialog = CustomDialog || DialogComponent;

  return (
    <DialogContext.Provider value={contextValue}>
      {dialogs.map(dialog => (
        <RenderedDialog
          key={dialog.id}
          ref={(ref: ManagedDialogRef) => {
            if (ref) {
              dialogRefs.current.set(dialog.id, ref);
            }
          }}
          onClose={hide}
          isOpen={true}
          {...dialog}
        />
      ))}
      {children}
    </DialogContext.Provider>
  );
};

export { DialogProvider };
