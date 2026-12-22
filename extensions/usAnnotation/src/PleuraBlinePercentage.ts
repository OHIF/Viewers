type Listener = () => void;

const listeners = new Set<Listener>();

/** Whether the viewport overlay shows the B-line/pleura percentage. */
export let showPercentage = true;

/**
 * Sets whether the viewport overlay shows the B-line/pleura percentage, and
 * tells the overlays and panels that read it.
 * @param value - Boolean indicating whether to show the percentage
 */
export function setShowPercentage(value: boolean) {
  if (showPercentage === value) {
    return;
  }
  showPercentage = value;
  listeners.forEach(listener => listener());
}

/** Whether the viewport overlay shows the B-line/pleura percentage. */
export function getShowPercentage(): boolean {
  return showPercentage;
}

/**
 * Calls `listener` each time the setting changes, as `useSyncExternalStore`
 * subscribes.
 * @returns the function that removes the listener
 */
export function subscribeToShowPercentage(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
