import type { Page } from '@playwright/test';

/** Returns the ids of the 3D viewports that render the orientation cube. */
export const getOrientationCubeViewportIds = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const { cornerstone, cornerstoneTools } = window as any;
    const { toolName } = cornerstoneTools.OrientationControllerTool;
    return cornerstone
      .getEnabledElements()
      .map(({ viewport }) => viewport)
      .filter(
        viewport =>
          viewport.type === 'volume3d' &&
          cornerstoneTools.ToolGroupManager.getToolGroupForViewport(
            viewport.id,
            viewport.renderingEngineId
          )
            ?.getToolInstance(toolName)
            ?.hasOrientationMarker(viewport.id)
      )
      .map(({ id }) => id);
  });

/**
 * Waits longer than `OrientationControllerTool.ADD_MARKER_DELAY_MS`, the delay before
 * the cube appears. A check for no cube without this wait always passes.
 */
export const waitPastOrientationCubeDelay = async (page: Page, extraMs = 500): Promise<void> => {
  const delayMs = await page.evaluate(
    () => (window as any).cornerstoneTools.OrientationControllerTool.ADD_MARKER_DELAY_MS
  );
  await page.waitForTimeout(delayMs + extraMs);
};
