import type { Page } from '@playwright/test';
import {
  attemptAction,
  expect,
  reduce3DViewportSize,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';

const CAPTURE_VIEWPORT_ID = 'cornerstone-viewport-download-form';

// Longer than the 100 ms delay of the form plus the 500 ms delay of the cube.
const CUBE_DELAY_MS = 1000;

const getCubeState = (page: Page) =>
  page.evaluate(captureViewportId => {
    const { cornerstone, cornerstoneTools } = window as any;
    const toolGroup = cornerstoneTools.ToolGroupManager.getToolGroup('volume3d');
    const hasCube = viewport =>
      viewport
        .getRenderingEngine()
        .getOffscreenMultiRenderWindow(viewport.id)
        .getRenderers()
        .some(({ id }) => id.startsWith(`${viewport.id}::orientation-controller`));
    const viewports = cornerstone
      .getEnabledElements()
      .map(({ viewport }) => viewport)
      .filter(({ type }) => type === 'volume3d');
    const capture = viewports.find(({ id }) => id === captureViewportId);
    const source = viewports.find(({ id }) => id !== captureViewportId);

    return {
      mode: toolGroup?.getToolOptions('OrientationControllerTool')?.mode,
      sourceHasCube: !!source && hasCube(source),
      captureIsReady:
        !!capture?.getActors().length && toolGroup.getViewportIds().includes(captureViewportId),
      captureHasCube: !!capture && hasCube(capture),
    };
  }, CAPTURE_VIEWPORT_ID);

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785';
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 2000);
});

test('should never show the orientation cube in the captured image', async ({
  page,
  mainToolbarPageObject,
  DOMOverlayPageObject,
}) => {
  const { captureViewport } = DOMOverlayPageObject.dialog;
  const cubeIsOnSource = { mode: 'Enabled', sourceHasCube: true };
  const captureHasNoCube = { captureIsReady: true, captureHasCube: false };

  await mainToolbarPageObject.layoutSelection.threeDOnly.click();
  await attemptAction(() => reduce3DViewportSize(page), 10, 100);
  await waitForViewportsRendered(page);
  await expect.poll(() => getCubeState(page)).toMatchObject(cubeIsOnSource);

  await mainToolbarPageObject.capture.click();
  await expect(captureViewport.includeAnnotations).toBeChecked();
  await expect.poll(() => getCubeState(page)).toMatchObject({ captureIsReady: true });
  // The cube appears after a delay, so a check without a wait always passes.
  await page.waitForTimeout(CUBE_DELAY_MS);
  expect(await getCubeState(page)).toMatchObject(captureHasNoCube);

  await captureViewport.toggleAnnotations();
  await expect(captureViewport.includeAnnotations).not.toBeChecked();
  await page.waitForTimeout(CUBE_DELAY_MS);
  expect(await getCubeState(page)).toMatchObject(captureHasNoCube);

  await captureViewport.toggleAnnotations();
  await expect(captureViewport.includeAnnotations).toBeChecked();
  await page.waitForTimeout(CUBE_DELAY_MS);
  expect(await getCubeState(page)).toMatchObject(captureHasNoCube);

  await captureViewport.cancel();
  await expect.poll(() => getCubeState(page)).toMatchObject(cubeIsOnSource);
});
