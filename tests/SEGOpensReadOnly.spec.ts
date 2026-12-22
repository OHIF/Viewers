import {
  checkForViewportScreenshot,
  expect,
  screenShotPaths,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';
import {
  checkPaint,
  countLabelmapVoxels,
  getColoredPixelRatio,
  getDisplaySetUID,
  getPaneFindings,
  setPaneZoom,
} from './utils/findings';

const STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';
const SEGMENT_COUNT = 13;

test.beforeEach(
  async ({ page, leftPanelPageObject, rightPanelPageObject, DOMOverlayPageObject }) => {
    await visitStudy(page, STUDY_UID, 'viewer', 2000);
    await rightPanelPageObject.toggle();
    await leftPanelPageObject.loadSeriesByModality('SEG');
    // The badge shows once the SEG is loaded and drawn in the pane that opened it.
    await expect(DOMOverlayPageObject.viewport.findingsBadge('default').locator).toBeVisible({
      timeout: 30_000,
    });
    await waitForViewportsRendered(page);
  }
);

test('shows a SEG read-only over the CT it references, with no prompt', async ({
  page,
  DOMOverlayPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  await expect(badge.locator).toContainText('SEG · Read only');
  await expect(badge.load.button).toBeVisible();
  await expect(badge.close.button).toBeVisible();
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);

  await expect(rightPanelPageObject.noToolsSegmentationPanel.panel.rows).toHaveCount(SEGMENT_COUNT);
  await expect(rightPanelPageObject.segmentationPanelStatus.readOnly).toContainText(
    'Read-only SEG'
  );

  const segUID = await getDisplaySetUID(page, { modality: 'SEG' });
  const ctUID = await getDisplaySetUID(page, { modality: 'CT' });
  const pane = await getPaneFindings(page, 'default');
  expect(pane).toMatchObject({
    sourceDisplaySetUID: ctUID,
    openedDisplaySetUID: segUID,
    editing: false,
    collections: { [segUID]: 'view' },
  });
  expect(pane.segmentations).toEqual([
    expect.objectContaining({
      collectionId: segUID,
      mode: 'view',
      readOnly: true,
      visible: true,
      wouldDraw: true,
      representation: 'Labelmap',
    }),
  ]);
  const [{ segmentationId }] = pane.segmentations;
  expect(await countLabelmapVoxels(page, segmentationId)).toBeGreaterThan(0);
  expect(
    (await checkPaint(page, { viewportId: 'default', segmentationId })).allowed,
    'A SEG under review must refuse edits'
  ).toBe(false);

  expect(await getColoredPixelRatio(page, 'default')).toBeGreaterThan(0);
  await checkForViewportScreenshot({
    page,
    viewport: await viewportPageObject.active,
    screenshotPath: screenShotPaths.segOpensReadOnly.openedReadOnly,
  });
  await setPaneZoom(page, 'default', 4);
  await waitForViewportsRendered(page);
  await checkForViewportScreenshot({
    page,
    viewport: await viewportPageObject.active,
    screenshotPath: screenShotPaths.segOpensReadOnly.zoomedReadOnly,
  });
});
