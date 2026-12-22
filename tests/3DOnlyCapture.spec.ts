import type { Page } from '@playwright/test';
import {
  attemptAction,
  expect,
  getOrientationCubeViewportIds,
  reduce3DViewportSize,
  test,
  visitStudy,
  waitForViewportsRendered,
  waitPastOrientationCubeDelay,
} from './utils';

const CAPTURE_VIEWPORT_ID = 'cornerstone-viewport-download-form';

const getCubeState = async (page: Page) => {
  const cubeViewportIds = await getOrientationCubeViewportIds(page);
  const state = await page.evaluate(captureViewportId => {
    const { cornerstone, cornerstoneTools } = window as any;
    const toolGroup = cornerstoneTools.ToolGroupManager.getToolGroup('volume3d');
    const capture = cornerstone.getEnabledElementByViewportId(captureViewportId)?.viewport;

    return {
      mode: toolGroup?.getToolOptions('OrientationControllerTool')?.mode,
      captureIsReady:
        !!capture?.getActors().length && toolGroup.getViewportIds().includes(captureViewportId),
    };
  }, CAPTURE_VIEWPORT_ID);

  return {
    ...state,
    sourceHasCube: cubeViewportIds.some(id => id !== CAPTURE_VIEWPORT_ID),
    captureHasCube: cubeViewportIds.includes(CAPTURE_VIEWPORT_ID),
  };
};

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
  // The extra wait of 500 ms is longer than the 100 ms delay of the form.
  await waitPastOrientationCubeDelay(page);
  expect(await getCubeState(page)).toMatchObject(captureHasNoCube);

  await captureViewport.toggleAnnotations();
  await expect(captureViewport.includeAnnotations).not.toBeChecked();
  await waitPastOrientationCubeDelay(page);
  expect(await getCubeState(page)).toMatchObject(captureHasNoCube);

  await captureViewport.toggleAnnotations();
  await expect(captureViewport.includeAnnotations).toBeChecked();
  await waitPastOrientationCubeDelay(page);
  expect(await getCubeState(page)).toMatchObject(captureHasNoCube);

  await captureViewport.cancel();
  await expect.poll(() => getCubeState(page)).toMatchObject(cubeIsOnSource);
});
