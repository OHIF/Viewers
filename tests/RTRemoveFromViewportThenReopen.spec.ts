import {
  checkForViewportScreenshot,
  expect,
  getViewportCanvasStats,
  screenShotPaths,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';
import { getDisplaySetUID, getPaneFindings } from './utils/findings';

const STUDY_UID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
// A slice that the threshold outline, the big sphere and the large box cross.
const SLICE_WITH_CONTOURS = 11;

test.beforeEach(async ({ page, leftPanelPageObject }) => {
  await visitStudy(page, STUDY_UID, 'viewer', 2000);
  // The PET that the RTSTRUCT was drawn on.
  await leftPanelPageObject.loadSeriesByDescription('AC192');
  await waitForViewportsRendered(page);
});

test('removes a read-only RTSTRUCT from the viewport, keeps its images, and shows it again when reopened', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const activeViewport = await viewportPageObject.active;
  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  const { panel } = rightPanelPageObject.noToolsSegmentationPanel;
  const petUID = await getDisplaySetUID(page, { modality: 'PT', description: 'AC192' });

  const openRTSTRUCT = async () => {
    await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
    await expect(badge.locator).toContainText('RTSTRUCT · Read only', { timeout: 30_000 });
    await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
    const rtUID = await getDisplaySetUID(page, { modality: 'RTSTRUCT' });
    await expect
      .poll(async () => (await getPaneFindings(page, 'default')).segmentations)
      .toEqual([expect.objectContaining({ collectionId: rtUID, readOnly: true, wouldDraw: true })]);
    await activeViewport.sliceNavigation.toSlice(SLICE_WITH_CONTOURS);
    await expect(activeViewport.svg('path')).toHaveCount(3);
  };

  const removeRTSTRUCT = async () => {
    await panel.moreMenu.removeFromViewport();
    await expect(panel.rows).toHaveCount(0);
    await expect(badge.locator).toHaveCount(0);
    await expect(activeViewport.svg('path')).toHaveCount(0);
    await waitForViewportsRendered(page);
    const pane = await getPaneFindings(page, 'default');
    expect(pane.segmentations).toEqual([]);
    // The PET stays in the pane, drawn.
    expect(pane.sourceDisplaySetUID).toBe(petUID);
    expect((await getViewportCanvasStats({ page })).nonBlackRatio).toBeGreaterThan(0.05);
  };

  await openRTSTRUCT();
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.rtRemoveFromViewportThenReopen.opened,
  });

  await rightPanelPageObject.toggle();
  await removeRTSTRUCT();
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.rtRemoveFromViewportThenReopen.removed,
  });

  await openRTSTRUCT();
  await expect(panel.getSegmentLabels()).toHaveText([
    'Threshold',
    'Big Sphere',
    'Small Sphere',
    'Large Box',
  ]);
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.rtRemoveFromViewportThenReopen.reopened,
  });

  await removeRTSTRUCT();
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.rtRemoveFromViewportThenReopen.removedAgain,
  });
});
