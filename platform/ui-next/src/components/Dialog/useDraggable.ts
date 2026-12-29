import { useRef, type PointerEvent } from 'react';

type DialogPointerEvent = PointerEvent<HTMLDivElement>;

/**
 * Capture a single pointer on the dialog. Closing a dialog mid-drag releases
 * capture along with the node, with no window listeners left behind.
 */
export function useDraggable() {
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  function onPointerDown(event: DialogPointerEvent) {
    const target = event.target;
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      !(target instanceof Element) ||
      !target.closest('.drag-handle') ||
      target.closest('button, input, a, select, textarea')
    ) {
      return;
    }
    const node = event.currentTarget;
    const bounds = node.getBoundingClientRect();
    node.setPointerCapture(event.pointerId);
    // Switch from centered to explicit coordinates without moving the dialog.
    node.style.transform = 'none';
    node.style.left = bounds.left + 'px';
    node.style.top = bounds.top + 'px';
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX - bounds.left,
      y: event.clientY - bounds.top,
    };
  }

  function onPointerMove(event: DialogPointerEvent) {
    const start = drag.current;
    if (!start || event.pointerId !== start.pointerId) {
      return;
    }
    const node = event.currentTarget;
    node.style.left = event.clientX - start.x + 'px';
    node.style.top = event.clientY - start.y + 'px';
  }

  function onLostPointerCapture(event: DialogPointerEvent) {
    if (event.pointerId === drag.current?.pointerId) {
      drag.current = null;
    }
  }

  return { onPointerDown, onPointerMove, onLostPointerCapture };
}
