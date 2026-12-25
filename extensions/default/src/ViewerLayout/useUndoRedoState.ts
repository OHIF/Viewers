import { useSyncExternalStore } from 'react';
import { eventTarget, utilities as csUtilities } from '@cornerstonejs/core';
import { Enums as csToolsEnums } from '@cornerstonejs/tools';

const { DefaultHistoryMemo } = csUtilities.HistoryMemo;
const { UNDO_STATE_CHANGED } = csToolsEnums.Events;

function subscribe(onChange: () => void) {
  eventTarget.addEventListener(UNDO_STATE_CHANGED, onChange);
  return () => eventTarget.removeEventListener(UNDO_STATE_CHANGED, onChange);
}
const readCanUndo = () => DefaultHistoryMemo.canUndo;
const readCanRedo = () => DefaultHistoryMemo.canRedo;

/**
 * Tracks whether an undo/redo is currently available so the header buttons can
 * be disabled (greyed out) when there is nothing to undo/redo.
 */
export function useUndoRedoState(): { canUndo: boolean; canRedo: boolean } {
  const canUndo = useSyncExternalStore(subscribe, readCanUndo);
  const canRedo = useSyncExternalStore(subscribe, readCanRedo);
  return { canUndo, canRedo };
}

export default useUndoRedoState;
