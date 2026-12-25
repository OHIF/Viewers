import {
  addOHIFGlobalCustomizations,
  checkForViewportScreenshot,
  screenShotPaths,
  test,
  expect,
  waitForViewportsRendered,
  visitStudy,
} from './utils';
import { countLabelmapVoxels, getPaneFindings } from './utils/findings';
import { press } from './utils/keyboardUtils';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';
  const mode = 'segmentation';
  await visitStudy(page, studyInstanceUID, mode, 2000);
});

test('should prevent editing of label map segmentations when panelSegmentation.disableEditing is true', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  // disable editing of segmentations via the customization service
  await addOHIFGlobalCustomizations(page, {
    'panelSegmentation.disableEditing': true,
  });
  await rightPanelPageObject.labelMapSegmentationPanel.select();

  await leftPanelPageObject.loadSeriesByModality('SEG');
  const badge = DOMOverlayPageObject.viewport.openedBadge('default');
  await expect(badge.locator).toContainText('SEG · Read only', { timeout: 30000 });
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
  // Loading ends the review. It does not make the segments editable.
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);
  await waitForViewportsRendered(page);

  // navigate to the 12th image and ensure the correct overlay is displayed
  await press({ page, key: 'ArrowDown', nTimes: 11 });

  const activeViewport = await viewportPageObject.active;

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.labelMapSegLocking.globalLockedSegPreEdit,
  });

  const [{ segmentationId }] = (await getPaneFindings(page, 'default')).segmentations;
  const voxels = await countLabelmapVoxels(page, segmentationId);
  expect(voxels).toBeGreaterThan(0);

  // The segments stay read-only, so the eraser cannot be chosen. The commands stand in for an
  // eraser that was already active when editing became disabled. Attempt to erase the segmentations
  // with it. The largest radius helps ensure the entire image is erased. The mode limits it to
  // 99.5.
  await expect(rightPanelPageObject.labelMapSegmentationPanel.tools.eraser.button).toBeDisabled();
  const activeEraser = await page.evaluate(() => {
    const { commandsManager, cornerstoneTools, services } = window as any;
    commandsManager.runCommand('setToolActive', { toolName: 'CircularEraser' });
    commandsManager.runCommand('setBrushSize', { value: 1000 });
    const toolGroup = services.toolGroupService.getToolGroupForViewport('default');
    return {
      primaryTool: toolGroup.getActivePrimaryMouseButtonTool(),
      radius: cornerstoneTools.utilities.segmentation.getBrushSizeForToolGroup(
        toolGroup.id,
        'CircularEraser'
      ),
    };
  });
  expect(activeEraser).toEqual({ primaryTool: 'CircularEraser', radius: 99.5 });

  // Attempt to erase the segmentations by dragging the eraser tool across the image several times.
  const defaultViewport = await viewportPageObject.getById('default');
  await defaultViewport.normalizedDragAt({
    start: { x: 0.01, y: 0.25 },
    end: { x: 1.0, y: 0.25 },
  });
  await defaultViewport.normalizedDragAt({
    start: { x: 0.01, y: 0.5 },
    end: { x: 1.0, y: 0.5 },
  });
  await defaultViewport.normalizedDragAt({
    start: { x: 0.01, y: 0.75 },
    end: { x: 1.0, y: 0.75 },
  });

  expect(await countLabelmapVoxels(page, segmentationId)).toBe(voxels);

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.labelMapSegLocking.globalLockedSegPostEdit,
  });
});

test('should allow editing of label map segmentations when panelSegmentation.disableEditing is false', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  // disable editing of segmentations via the customization service
  await addOHIFGlobalCustomizations(page, {
    'panelSegmentation.disableEditing': false,
  });

  await rightPanelPageObject.labelMapSegmentationPanel.select();

  await leftPanelPageObject.loadSeriesByModality('SEG');
  const badge = DOMOverlayPageObject.viewport.openedBadge('default');
  await expect(badge.locator).toContainText('SEG · Read only', { timeout: 30000 });
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);
  await waitForViewportsRendered(page);

  // navigate to the 12th image and ensure the correct overlay is displayed
  await press({ page, key: 'ArrowDown', nTimes: 11 });

  const activeViewport = await viewportPageObject.active;

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.labelMapSegLocking.globalUnlockedSegPreEdit,
  });

  const [{ segmentationId }] = (await getPaneFindings(page, 'default')).segmentations;
  const voxels = await countLabelmapVoxels(page, segmentationId);
  expect(voxels).toBeGreaterThan(0);

  // Attempt to erase the segmentations.
  await rightPanelPageObject.labelMapSegmentationPanel.tools.eraser.click();

  // Use the largest eraser radius to help ensure the eraser passes over the entire image.
  await rightPanelPageObject.labelMapSegmentationPanel.tools.eraser.setRadius(1000);

  // Attempt to erase the segmentations by dragging the eraser tool across the image several times.
  const defaultViewport = await viewportPageObject.getById('default');
  await defaultViewport.normalizedDragAt({
    start: { x: 0.01, y: 0.25 },
    end: { x: 1.0, y: 0.25 },
  });
  await defaultViewport.normalizedDragAt({
    start: { x: 0.01, y: 0.5 },
    end: { x: 1.0, y: 0.5 },
  });
  await defaultViewport.normalizedDragAt({
    start: { x: 0.01, y: 0.75 },
    end: { x: 1.0, y: 0.75 },
  });

  await expect.poll(() => countLabelmapVoxels(page, segmentationId)).toBeLessThan(voxels);

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.labelMapSegLocking.globalUnlockedSegPostEdit,
  });
});
