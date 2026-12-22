import type { Page } from '@playwright/test';

import {
  checkForGridScreenshot,
  checkForViewportScreenshot,
  expect,
  screenShotPaths,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';
import {
  expectLabelmapOnThreePlanes,
  getColoredPixelRatio,
  getDisplaySetUID,
  getPaneFindings,
  getPaneIds,
  getStoredSegmentationIds,
} from './utils/findings';

const MR_STUDY_UID = '1.3.12.2.1107.5.2.32.35162.30000015050317233592200000046';
const CT_STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';
const CT_SEGMENT_COUNT = 13;
// Building the MPR volumes can take longer than the 15s default.
const VOLUME_TIMEOUT = 60_000;

/** Every pane of the grid lists the SEG read-only and draws it. */
async function expectSEGReadOnlyInEveryPane(page: Page, segUID: string, paneCount: number) {
  await expect.poll(() => getPaneIds(page), { timeout: VOLUME_TIMEOUT }).toHaveLength(paneCount);
  for (const viewportId of await getPaneIds(page)) {
    await expect
      .poll(async () => (await getPaneFindings(page, viewportId))?.segmentations ?? [], {
        message: `${viewportId} shows the SEG read-only`,
        timeout: VOLUME_TIMEOUT,
      })
      .toEqual([
        expect.objectContaining({
          collectionId: segUID,
          mode: 'view',
          readOnly: true,
          visible: true,
          wouldDraw: true,
        }),
      ]);
  }
}

test.describe('a SEG of an MR', () => {
  test.beforeEach(async ({ page, rightPanelPageObject }) => {
    await visitStudy(page, MR_STUDY_UID, 'viewer', 2000);
    await rightPanelPageObject.toggle();
  });

  test('stays read-only on every plane after switching to MPR and to axial primary', async ({
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await leftPanelPageObject.loadSeriesByModality('SEG');
    await expect(DOMOverlayPageObject.viewport.openedBadge('default').locator).toContainText(
      'SEG · Read only',
      { timeout: 30_000 }
    );
    await waitForViewportsRendered(page);
    const segUID = await getDisplaySetUID(page, { modality: 'SEG' });
    await checkForViewportScreenshot({
      page,
      viewport: await viewportPageObject.active,
      screenshotPath: screenShotPaths.segReadOnlyAcrossLayouts.beforeMPR,
    });

    await mainToolbarPageObject.layoutSelection.MPR.click();
    await expect(viewportPageObject.panes).toHaveCount(3);
    await expectSEGReadOnlyInEveryPane(page, segUID, 3);
    await waitForViewportsRendered(page, { timeout: VOLUME_TIMEOUT });
    await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
    await expectLabelmapOnThreePlanes(page, segUID);

    await mainToolbarPageObject.layoutSelection.axialPrimary.click();
    await expectSEGReadOnlyInEveryPane(page, segUID, 3);
    await waitForViewportsRendered(page, { timeout: VOLUME_TIMEOUT });
    await expectLabelmapOnThreePlanes(page, segUID);
  });

  test('opened from MPR, shows in that plane alone until Load keeps it on every plane', async ({
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await mainToolbarPageObject.layoutSelection.MPR.click();
    await expect(viewportPageObject.panes).toHaveCount(3);
    await waitForViewportsRendered(page, { timeout: VOLUME_TIMEOUT });
    await checkForGridScreenshot({
      page,
      viewportPageObject,
      screenshotPath: screenShotPaths.segReadOnlyAcrossLayouts.mprBeforeSEG,
    });

    await leftPanelPageObject.loadSeriesByModality('SEG');
    await expect(DOMOverlayPageObject.viewport.openedBadges).toHaveCount(1, {
      timeout: 30_000,
    });
    await expect(DOMOverlayPageObject.viewport.openedBadges).toContainText('SEG · Read only');
    const segUID = await getDisplaySetUID(page, { modality: 'SEG' });
    await waitForViewportsRendered(page, { timeout: VOLUME_TIMEOUT });
    const planes = await Promise.all((await getPaneIds(page)).map(id => getPaneFindings(page, id)));
    const [review, ...others] = planes.sort(
      (a, b) => b.segmentations.length - a.segmentations.length
    );
    expect(review).toMatchObject({
      openedDisplaySetUID: segUID,
      segmentations: [{ collectionId: segUID, readOnly: true, wouldDraw: true }],
    });
    for (const { viewportId, segmentations } of others) {
      expect(segmentations, `${viewportId} did not open the SEG`).toEqual([]);
      expect(await getColoredPixelRatio(page, viewportId)).toBe(0);
    }

    // Basic viewer: Load keeps the stored SEG, locked, and the badge goes.
    await DOMOverlayPageObject.viewport.openedBadge(review.viewportId).load.click();
    await expect(DOMOverlayPageObject.viewport.openedBadges).toHaveCount(0);
    expect(await getStoredSegmentationIds(page)).toEqual([segUID]);
    await expectSEGReadOnlyInEveryPane(page, segUID, 3);
    await waitForViewportsRendered(page, { timeout: VOLUME_TIMEOUT });
    await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
    await expectLabelmapOnThreePlanes(page, segUID);

    await mainToolbarPageObject.layoutSelection.axialPrimary.click();
    await expectSEGReadOnlyInEveryPane(page, segUID, 3);
    await waitForViewportsRendered(page, { timeout: VOLUME_TIMEOUT });
    await expectLabelmapOnThreePlanes(page, segUID);
  });
});

test.describe('a SEG of a CT', () => {
  test.beforeEach(
    async ({ page, DOMOverlayPageObject, leftPanelPageObject, rightPanelPageObject }) => {
      await visitStudy(page, CT_STUDY_UID, 'viewer', 2000);
      await rightPanelPageObject.toggle();
      await leftPanelPageObject.loadSeriesByModality('SEG');
      await expect(DOMOverlayPageObject.viewport.openedBadge('default').locator).toBeVisible({
        timeout: 30_000,
      });
    }
  );

  test('lists every segment and draws them as read-only surfaces in 3D only', async ({
    page,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const segUID = await getDisplaySetUID(page, { modality: 'SEG' });

    await mainToolbarPageObject.layoutSelection.threeDOnly.click();
    await expect
      .poll(async () => (await viewportPageObject.active).getViewportType(), {
        timeout: VOLUME_TIMEOUT,
      })
      .toBe('volume3d');

    await expect(
      rightPanelPageObject.noToolsSegmentationPanel.panel.rows,
      'The side panel should list every segment for the 3D only view.'
    ).toHaveCount(CT_SEGMENT_COUNT);
    const [viewportId] = await getPaneIds(page);
    await expect
      .poll(async () => (await getPaneFindings(page, viewportId))?.segmentations ?? [], {
        timeout: VOLUME_TIMEOUT,
      })
      .toEqual([
        expect.objectContaining({
          collectionId: segUID,
          mode: 'view',
          readOnly: true,
          visible: true,
          representation: 'Surface',
        }),
      ]);
  });
});
