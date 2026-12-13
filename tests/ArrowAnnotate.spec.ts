import {
  checkForViewportScreenshot,
  expect,
  expectAnnotationLabelText,
  getAnnotationStats,
  screenShotPaths,
  test,
  visitStudy,
  waitForViewportsRendered,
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

  // Tracking updates the SVG and the panel without changing image pixels.
  await DOMOverlayPageObject.viewport.measurementTracking.confirm.click();
  await expect(rightPanelPageObject.measurementsPanel.panel.rows).toHaveCount(1);
  await waitForViewportsRendered(page);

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

for (const action of ['Cancel', 'Escape']) {
  test(`${action} dismisses an unlabeled arrow and leaves the next measurement undoable`, async ({
    page,
    DOMOverlayPageObject,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    await rightPanelPageObject.measurementsPanel.select();
    const active = await viewportPageObject.active;
    const { input } = DOMOverlayPageObject.dialog;
    const { rows } = rightPanelPageObject.measurementsPanel.panel;
    await mainToolbarPageObject.measurementTools.arrowAnnotate.click();
    const line = [
      { x: 0.4, y: 0.35 },
      { x: 0.6, y: 0.35 },
    ];
    await active.normalizedClickAt(line);
    await expect(input.locator).toBeVisible();
    if (action === 'Escape') await page.keyboard.press('Escape');
    else await input.cancel();
    await expect(input.locator).toBeHidden();
    await expect(active.nthAnnotation(0).locator).toHaveCount(0);
    await expect(rows).toHaveCount(0);
    await expect(mainToolbarPageObject.undo.button).toBeDisabled();
    await mainToolbarPageObject.measurementTools.length.click();
    await active.normalizedClickAt(line);
    await DOMOverlayPageObject.viewport.measurementTracking.confirm.click();
    await expect(rows).toHaveCount(1);
    await waitForViewportsRendered(page);
    await mainToolbarPageObject.undo.click();
    await expect(rows).toHaveCount(0);
    await expect(active.nthAnnotation(0).locator).toHaveCount(0);
    await expect(mainToolbarPageObject.undo.button).toBeDisabled();
    await mainToolbarPageObject.redo.click();
    await expect(rows).toHaveCount(1);
  });
}
