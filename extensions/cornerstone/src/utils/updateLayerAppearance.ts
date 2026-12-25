import type { PlanarDisplaySetAppearance, Volume3DDisplaySetAppearance } from '@cornerstonejs/core';

type Appearance = Partial<PlanarDisplaySetAppearance & Volume3DDisplaySetAppearance>;

/** Only change layers still present in the committed scene. Menus can outlive a drag or a layout change. */
export function updateLayerAppearance(
  viewport: {
    getEffectiveDisplaySetAppearance(id: string): Appearance | undefined;
    setDisplaySetAppearance(id: string, change: Appearance): void;
    render(): void;
  },
  displaySetId: string,
  change: Appearance
) {
  if (displaySetId && viewport.getEffectiveDisplaySetAppearance(displaySetId)) {
    viewport.setDisplaySetAppearance(displaySetId, change);
    viewport.render();
  }
}
