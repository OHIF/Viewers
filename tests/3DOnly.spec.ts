import {
  attemptAction,
  checkForViewportScreenshot,
  expect,
  reduce3DViewportSize,
  screenShotPaths,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785';
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 2000);
});

test.describe('3D only Test', async () => {
  test('should render 3D only correctly.', async ({
    page,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await mainToolbarPageObject.layoutSelection.threeDOnly.click();
    await attemptAction(() => reduce3DViewportSize(page), 10, 100);
    await waitForViewportsRendered(page);
    // Use a 4 percent diff pixel ratio to account for slight color differences in the 3D viewport
    const activeViewport = await viewportPageObject.active;

    await checkForViewportScreenshot({
      page,
      viewport: activeViewport,
      screenshotPath: screenShotPaths.threeDOnly.threeDOnlyDisplayedCorrectly,
      maxDiffPixelRatio: 0.04,
    });

    // The screenshot tolerance is larger than the orientation cube, so check the tool itself.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as any).cornerstoneTools.ToolGroupManager.getToolGroup(
              'volume3d'
            )?.getToolOptions('OrientationControllerTool')?.mode
        )
      )
      .toBe('Enabled');
  });
});
