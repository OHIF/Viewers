import { Enums, eventTarget } from '@cornerstonejs/core';
import {
  applyInteractiveFidelityPreference,
  readInteractiveFidelityPreference,
} from './interactiveFidelityPreference';

/**
 * Apply stored Interactive 3D quality prefs to CS3D once, then re-apply Target
 * FPS per viewport on ELEMENT_ENABLED (viewport-only; no global setConfiguration,
 * so stack / MPR pipelines are not rewritten).
 */
export default function initInteractiveFidelity(): () => void {
  applyInteractiveFidelityPreference(readInteractiveFidelityPreference());

  const onElementEnabled = (event: Event) => {
    const viewportId = (event as CustomEvent<{ viewportId?: string }>).detail?.viewportId;
    if (!viewportId) {
      return;
    }
    // Viewport-only path: Target FPS APIs no-op unless legacy Volume3D.
    applyInteractiveFidelityPreference(readInteractiveFidelityPreference(), viewportId);
  };

  eventTarget.addEventListener(Enums.Events.ELEMENT_ENABLED, onElementEnabled);
  return () => {
    eventTarget.removeEventListener(Enums.Events.ELEMENT_ENABLED, onElementEnabled);
  };
}
