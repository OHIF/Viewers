import { useSyncExternalStore } from 'react';
import { eventTarget, utilities } from '@cornerstonejs/core';
import { Enums } from '@cornerstonejs/tools';

const { DefaultHistoryMemo } = utilities.HistoryMemo;

function subscribe(onChange: () => void) {
  const event = Enums.Events.UNDO_STATE_CHANGED;
  eventTarget.addEventListener(event, onChange);
  return () => eventTarget.removeEventListener(event, onChange);
}

/** The history owns availability. A lock or a completed asynchronous job can
 * change it without any pointer, annotation or segmentation event. */
export function useUndoRedoState() {
  const canUndo = useSyncExternalStore(subscribe, () => DefaultHistoryMemo.canUndo);
  const canRedo = useSyncExternalStore(subscribe, () => DefaultHistoryMemo.canRedo);
  return { canUndo, canRedo };
}

export default useUndoRedoState;
