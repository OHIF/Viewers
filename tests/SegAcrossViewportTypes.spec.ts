import type { Page } from '@playwright/test';

import {
  getViewportCanvasStats,
  reduce3DViewportSize,
  checkForViewportScreenshot,
  expect,
  screenShotPaths,
  test,
  visitStudy,
  waitForRenderCycleForAction,
  waitForViewportsRendered,
} from './utils';
import { getPaneFindings, getPaneIds } from './utils/findings';
import { expectRowNotSelected, expectRowSelected } from './utils/assertions';

const STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';
const SEGMENT_COUNT = 13;

// The liver is large enough to show on every MPR plane.
const LIVER_ROW = 5;
const NEW_LIVER_HEX = '#1E90FF';
const NEW_LIVER_CSS_RGB = 'rgb(30, 144, 255)';

const MAX_DIFF_PIXEL_RATIO = 0.002;

// The two kidney contours straddle the sagittal plane. The liver intersects
// all three planes. Check the actual DICOM colors on the canvas, including
// the right kidney (CIELab 42319, 26448, 26369).
async function expectMPRContours(page: Page, recolored = false) {
  const ids = await getPaneIds(page);
  expect(ids).toHaveLength(3);
  for (const [plane, viewportId] of ids.entries()) {
    await expect
      .poll(
        async () => {
          const { colors, width, height } = await getViewportCanvasStats({
            page,
            viewportId,
            palette: {
              liver: [217, 130, 101],
              blue: [30, 144, 255],
              rightKidney: [58, 171, 201],
              leftKidney: [10, 203, 154],
            },
          });
          const liver = recolored ? colors.blue : colors.liver;
          const otherColor = recolored ? colors.liver : colors.blue;
          const { rightKidney, leftKidney } = colors;
          return {
            liver:
              liver.pixels > 200 &&
              liver.xMax < width / 2 &&
              liver.yMin > height / 3 &&
              liver.yMax < (height * 2) / 3,
            otherColor: otherColor.pixels,
            right: rightKidney.pixels > 250 && rightKidney.xMax < width / 2,
            left: leftKidney.pixels > 250 && leftKidney.xMin > width / 2,
          };
        },
        { message: viewportId, timeout: 30000 }
      )
      .toEqual({
        liver: true,
        otherColor: 0,
        right: plane !== 1,
        left: plane !== 1,
      });
  }
}

async function switchLayout(page: Page, selectLayout: () => Promise<void>) {
  await waitForRenderCycleForAction(page, selectLayout, {
    needsRenderTimeout: 20000,
    renderedTimeout: 60000,
  });
}

test.beforeEach(
  async ({ page, leftPanelPageObject, DOMOverlayPageObject, rightPanelPageObject }) => {
    await visitStudy(page, STUDY_UID, 'segmentation', 2000);
    await leftPanelPageObject.loadSeriesByModality('SEG');
    const badge = DOMOverlayPageObject.viewport.openedBadge('default');
    await expect(badge.locator).toContainText('SEG · Read only', { timeout: 30000 });
    await badge.load.click();
    await expect(badge.locator).toHaveCount(0);

    await expect(rightPanelPageObject.labelMapSegmentationPanel.panel.rows).toHaveCount(
      SEGMENT_COUNT
    );
    await waitForViewportsRendered(page);
  }
);

test('keeps the labelmap drawn in the acquisition plane through MPR and back to one viewport', async ({
  page,
  leftPanelPageObject,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const acquisition = await viewportPageObject.active;
  const loadedId = (await getPaneFindings(page, 'default')).activeSegmentationId;
  expect(loadedId).toBeTruthy();
  await expect.poll(() => acquisition.getViewportType()).toBe('planar');
  await checkForViewportScreenshot({
    page,
    viewport: acquisition,
    screenshotPath: screenShotPaths.segAcrossViewportTypes.acquisitionBeforeMPR,
    maxDiffPixelRatio: MAX_DIFF_PIXEL_RATIO,
  });

  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.MPR.click());
  await expect(viewportPageObject.panes).toHaveCount(3);

  await expect(rightPanelPageObject.labelMapSegmentationPanel.panel.rows).toHaveCount(
    SEGMENT_COUNT
  );
  await expectMPRContours(page);

  // Restore a single pane, then reload the CT series.
  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.grid(1, 1).click());
  await expect(viewportPageObject.panes).toHaveCount(1);

  await switchLayout(page, () => leftPanelPageObject.loadSeriesByModality('CT'));
  const [id] = await getPaneIds(page);
  await expect
    .poll(async () => (await getPaneFindings(page, id))?.activeSegmentationId)
    .toBe(loadedId);
  // Reloading the same CT keeps the MPR slice. Return to the first image to
  // compare the original acquisition and its segmentation at the same location.
  await (await viewportPageObject.active).sliceNavigation.toFirstSlice();
  await waitForViewportsRendered(page);

  await expect(rightPanelPageObject.labelMapSegmentationPanel.panel.rows).toHaveCount(
    SEGMENT_COUNT
  );
  await checkForViewportScreenshot({
    page,
    viewport: await viewportPageObject.active,
    screenshotPath: screenShotPaths.segAcrossViewportTypes.oneUpAfterMPR,
    maxDiffPixelRatio: MAX_DIFF_PIXEL_RATIO,
  });
});

test('keeps every segment when switching from 3D to MPR', async ({
  page,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const { rows } = rightPanelPageObject.labelMapSegmentationPanel.panel;

  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.threeDOnly.click());
  await expect
    .poll(async () => (await viewportPageObject.active).getViewportType(), { timeout: 60_000 })
    .toBe('volume3d');
  await expect(rows).toHaveCount(SEGMENT_COUNT);
  const [viewportId] = await getPaneIds(page);
  await expect
    .poll(async () => (await getPaneFindings(page, viewportId))?.segmentations[0], {
      timeout: 60_000,
    })
    .toMatchObject({ representation: 'Surface', visible: true, wouldDraw: true });

  // The CT can render while Cornerstone is still building the surfaces. Mounting
  // them resets the camera, so wait for every segment before zooming and switching.
  const mountedSurfaces = () =>
    page.evaluate(viewportId => {
      const { cornerstoneViewportService } = (window as any).services;
      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
      return viewport
        .getDisplaySets({ includeSegmentations: true })
        .filter(({ options }) => options?.segmentationOverlay).length;
    }, viewportId);
  await expect.poll(mountedSurfaces, { timeout: 60_000 }).toBe(SEGMENT_COUNT);
  await reduce3DViewportSize(page);
  await waitForViewportsRendered(page, { timeout: 60_000 });

  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.MPR.click());
  await expect(viewportPageObject.panes).toHaveCount(3);

  await expect(rows).toHaveCount(SEGMENT_COUNT);
  await expectMPRContours(page);
});

test('keeps a changed segment color after switching to MPR', async ({
  page,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const liver = rightPanelPageObject.labelMapSegmentationPanel.panel.nthSegment(LIVER_ROW);
  await expect(liver.title).toHaveText('Liver');

  // Select the liver to navigate to a slice that shows it.
  await waitForRenderCycleForAction(page, () => liver.click());

  await waitForRenderCycleForAction(page, () => liver.actions.changeColor(NEW_LIVER_HEX));
  await expect(liver.rowDataColorHex).toHaveCSS('background-color', NEW_LIVER_CSS_RGB);
  await checkForViewportScreenshot({
    page,
    viewport: await viewportPageObject.active,
    screenshotPath: screenShotPaths.segAcrossViewportTypes.acquisitionAfterColorChange,
    maxDiffPixelRatio: MAX_DIFF_PIXEL_RATIO,
  });

  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.MPR.click());
  await expect(viewportPageObject.panes).toHaveCount(3);

  await expect(liver.rowDataColorHex).toHaveCSS('background-color', NEW_LIVER_CSS_RGB);
  await expectMPRContours(page, true);
});

test('keeps the selected segment selected across viewport types', async ({
  page,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const { panel } = rightPanelPageObject.labelMapSegmentationPanel;
  const spleen = panel.nthSegment(0);
  const liver = panel.nthSegment(LIVER_ROW);
  await expect(spleen.title).toHaveText('Spleen');
  await expect(liver.title).toHaveText('Liver');

  // The loaded segmentation starts with the first segment active.
  await expectRowSelected(spleen);
  await expectRowNotSelected(liver);

  await waitForRenderCycleForAction(page, () => liver.click());
  await expectRowSelected(liver);
  await expectRowNotSelected(spleen);

  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.MPR.click());
  await expect(viewportPageObject.panes).toHaveCount(3);
  await expectRowSelected(liver);
  await expectRowNotSelected(spleen);

  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.threeDOnly.click());
  await expect
    .poll(async () => (await viewportPageObject.active).getViewportType(), { timeout: 60_000 })
    .toBe('volume3d');
  await expectRowSelected(liver);
  await expectRowNotSelected(spleen);
});
