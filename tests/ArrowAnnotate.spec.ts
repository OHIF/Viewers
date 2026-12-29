import {
  checkForViewportScreenshot,
  expect,
  expectAnnotationLabelText,
  getAnnotationStats,
  screenShotPaths,
  test,
  visitStudy,
  waitForViewportRenderCycle,
} from './utils';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.25403.345050719074.3824.20170125095438.5';
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 2000);
});

test('should display the arrow tool and allow free-form text to be entered', async ({
  page,
  DOMOverlayPageObject,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  await rightPanelPageObject.measurementsPanel.select();

  await mainToolbarPageObject.measurementTools.arrowAnnotate.click();

  const activeViewport = await viewportPageObject.active;
  await activeViewport.clickAt([
    { x: 164, y: 234 },
    { x: 344, y: 232 },
  ]);

  await DOMOverlayPageObject.dialog.input.fillAndSave(
    'Ringo Starr was the drummer for The Beatles'
  );

  const viewportRenderCycle = waitForViewportRenderCycle(page);

  await DOMOverlayPageObject.viewport.measurementTracking.confirm.click();

  await viewportRenderCycle;

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.arrowAnnotate.arrowAnnotateDisplayedCorrectly0,
  });

  // Resolve the arrow annotation UID once; it remains stable across subsequent edits.
  const arrows = await getAnnotationStats(page, {
    toolName: 'ArrowAnnotate',
    requireStats: false,
  });
  expect(arrows.length).toBeGreaterThan(0);
  const annotationUID = arrows[0].annotationUID;

  await expectAnnotationLabelText({
    page,
    activeViewport,
    rightPanelPageObject,
    toolName: 'ArrowAnnotate',
    annotationUID,
    expectedText: 'Ringo Starr was the drummer for The Beatles',
  });

  // Double-clicking the arrow re-opens the text dialog. ArrowAnnotate stores its
  // text on `data.label`, so the new text replaces it across the viewport SVG,
  // the side panel and the annotation state.

  await activeViewport.doubleClickAt({ x: 164, y: 234 });

  await DOMOverlayPageObject.dialog.input.fillAndSave('Neil Peart was the drummer for Rush');

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.arrowAnnotate.arrowAnnotateDisplayedCorrectly1,
  });

  await expectAnnotationLabelText({
    page,
    activeViewport,
    rightPanelPageObject,
    toolName: 'ArrowAnnotate',
    annotationUID,
    expectedText: 'Neil Peart was the drummer for Rush',
  });

  // Renaming from the side panel updates the same `data.label`, so the new text
  // is reflected everywhere as well.

  await rightPanelPageObject.measurementsPanel.panel
    .nthMeasurement(0)
    .actions.rename('Drummer annotation arrow');

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.arrowAnnotate.arrowAnnotateDisplayedCorrectly2,
  });

  await expectAnnotationLabelText({
    page,
    activeViewport,
    rightPanelPageObject,
    toolName: 'ArrowAnnotate',
    annotationUID,
    expectedText: 'Drummer annotation arrow',
  });
});

test('cancelling an arrow releases the drawing and leaves the next arrow editable', async ({
  page,
  DOMOverlayPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await mainToolbarPageObject.measurementTools.arrowAnnotate.click();
  const viewport = await viewportPageObject.active;
  const dialog = DOMOverlayPageObject.dialog.input;
  const draw = async () => {
    await viewport.clickAt([
      { x: 164, y: 234 },
      { x: 344, y: 232 },
    ]);
    await expect(dialog.locator).toBeVisible();
  };
  const arrowLabels = () =>
    page.evaluate(() =>
      window.cornerstoneTools.annotation.state
        .getAnnotations({})
        .filter(arrow => arrow.metadata.toolName === 'ArrowAnnotate')
        .map(arrow => arrow.data.label)
    );

  await draw();
  await dialog.fillAndCancel('discard this');
  await expect.poll(arrowLabels).toEqual([]);
  await draw();
  await page.keyboard.press('Escape');
  await expect(dialog.locator).toBeHidden();
  await expect.poll(arrowLabels).toEqual([]);
  await draw();
  await dialog.fillAndSave('keep this');
  await expect.poll(arrowLabels).toEqual(['keep this']);
});
