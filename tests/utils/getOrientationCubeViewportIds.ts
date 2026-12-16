import type { Page } from '@playwright/test';

/** Returns the ids of the 3D viewports that render the orientation cube. */
export const getOrientationCubeViewportIds = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (window as any).cornerstone
      .getEnabledElements()
      .map(({ viewport }) => viewport)
      .filter(
        viewport =>
          viewport.type === 'volume3d' &&
          viewport
            .getRenderingEngine()
            .getOffscreenMultiRenderWindow(viewport.id)
            .getRenderers()
            .some(({ id }) => id.startsWith(`${viewport.id}::orientation-controller`))
      )
      .map(({ id }) => id)
  );
