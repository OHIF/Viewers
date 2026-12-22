import {
  checkForViewportScreenshot,
  expect,
  screenShotPaths,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';
import { getColoredPixelRatio, getDisplaySetUID, getPaneFindings } from './utils/findings';

const STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';
const SEGMENT_COUNT = 13;

test.beforeEach(async ({ page }) => {
  await visitStudy(page, STUDY_UID, 'segmentation', 2000);
});

test('removes a read-only SEG from the viewport and shows it again when reopened', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const activeViewport = await viewportPageObject.active;
  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  const { panel } = rightPanelPageObject.labelMapSegmentationPanel;

  const expectSEGShown = async (segUID: string) => {
    await expect(badge.locator).toContainText('SEG · Read only');
    await expect(panel.rows).toHaveCount(SEGMENT_COUNT);
    await waitForViewportsRendered(page);
    const pane = await getPaneFindings(page, 'default');
    expect(pane.segmentations).toEqual([
      expect.objectContaining({ collectionId: segUID, readOnly: true, wouldDraw: true }),
    ]);
    expect(await getColoredPixelRatio(page, 'default')).toBeGreaterThan(0);
  };

  const expectSEGRemoved = async () => {
    await expect(panel.rows).toHaveCount(0);
    await expect(badge.locator).toHaveCount(0);
    await waitForViewportsRendered(page);
    await expect
      .poll(async () => (await getPaneFindings(page, 'default')).segmentations)
      .toEqual([]);
    expect(await getColoredPixelRatio(page, 'default')).toBe(0);
  };

  for (const pass of ['first', 'second']) {
    await test.step(`${pass} open and remove`, async () => {
      await leftPanelPageObject.loadSeriesByModality('SEG');
      const segUID = await getDisplaySetUID(page, { modality: 'SEG' });
      await expect(badge.locator).toBeVisible({ timeout: 30_000 });
      await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
      await expectSEGShown(segUID);

      if (pass === 'second') {
        await checkForViewportScreenshot({
          page,
          viewport: activeViewport,
          screenshotPath: screenShotPaths.segRemoveFromViewportThenReopen.reopened,
        });
      }

      await panel.moreMenu.removeFromViewport();
      await expectSEGRemoved();
    });
  }

  // The source images stay, with no labelmap left over from either pass.
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.segRemoveFromViewportThenReopen.removedAgain,
  });
});
