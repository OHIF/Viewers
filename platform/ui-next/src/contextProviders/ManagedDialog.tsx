import React, { useImperativeHandle, useRef } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../components/Dialog/Dialog';
import { cn } from '../lib/utils';
import type { Types } from '@ohif/core';

type Position = {
  x: number;
  y: number;
};

export interface ManagedDialogProps extends Types.DialogOptions {
  ref?: React.Ref<ManagedDialogRef>;
}

export interface ManagedDialogRef {
  updatePosition: (position: Position) => void;
}

// An explicitly positioned menu opens above or to the left of its anchor
// when needed. Measure the mounted content before the first paint.
function positionDialog(node: HTMLDivElement, { x, y }: Position) {
  const { offsetWidth: width, offsetHeight: height } = node;
  const left = x + width > window.innerWidth ? x - width : x;
  const top = y + height > window.innerHeight ? y - height : y;
  node.style.transform = 'none';
  node.style.translate = 'none';
  node.style.left = Math.max(0, Math.min(left, window.innerWidth - width)) + 'px';
  node.style.top = Math.max(0, Math.min(top, window.innerHeight - height)) + 'px';
}

const ManagedDialog = ({
  id,
  isOpen,
  title,
  content: DialogContentComponent,
  contentProps,
  isDraggable,
  modal = false,
  shouldCloseOnEsc = false,
  shouldCloseOnOverlayClick = false,
  showOverlay = true,
  defaultPosition,
  onClose,
  unstyled,
  containerClassName,
  ref,
}: ManagedDialogProps) => {
  const contentNode = useRef<HTMLDivElement | null>(null);
  const position = useRef<Position | undefined>(defaultPosition);
  useImperativeHandle(
    ref,
    () => ({
      updatePosition(next) {
        position.current = next;
        if (contentNode.current) {
          positionDialog(contentNode.current, next);
        }
      },
    }),
    []
  );

  function contentRef(node: HTMLDivElement | null) {
    contentNode.current = node;
    if (node && position.current) {
      positionDialog(node, position.current);
    }
  }

  return (
    <Dialog
      open={isOpen}
      modal={modal}
      onOpenChange={open => {
        if (!open) {
          onClose(id);
        }
      }}
      isDraggable={isDraggable}
      shouldCloseOnEsc={shouldCloseOnEsc}
      shouldCloseOnOverlayClick={shouldCloseOnOverlayClick}
      showOverlay={showOverlay}
    >
      <DialogContent
        ref={contentRef}
        className={cn(unstyled ? 'p-0' : '', containerClassName)}
        unstyled={unstyled}
        style={defaultPosition ? { animation: 'none', margin: 0 } : undefined}
      >
        {!unstyled && <DialogHeader>{title && <DialogTitle>{title}</DialogTitle>}</DialogHeader>}
        <DialogContentComponent
          {...contentProps}
          hide={() => onClose(id)}
        />
      </DialogContent>
    </Dialog>
  );
};

ManagedDialog.displayName = 'ManagedDialog';

export default ManagedDialog;
