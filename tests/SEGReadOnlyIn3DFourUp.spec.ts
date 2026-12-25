import type { Page } from '@playwright/test';

import {
  attemptAction,
  checkForGridScreenshot,
  expect,
  reduce3DViewportSize,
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
  getPaneView,
  type PaneFindings,
} from './utils/findings';

const MPR_STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785';
const SEG_STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';
// Four viewports with volumes and a 3D rendering take long to settle.
const RENDER_TIMEOUT = 240_000;

/** The panes that draw the display set, with what they show of findings. */
async function panesOfSource(page: Page, sourceUID: string): Promise<PaneFindings[]> {
  const panes = await Promise.all(
    (await getPaneIds(page)).map(viewportId => getPaneFindings(page, viewportId))
  );
  return panes.filter(pane => pane?.sourceDisplaySetUID === sourceUID);
}

/** The display set that the 3D pane draws. */
const sourceIn3D = (page: Page): Promise<string | undefined> =>
  page.evaluate(() => {
    const { viewportGridService, cornerstoneViewportService } = (window as any).services;
    const viewportId = [...viewportGridService.getState().viewports.keys()].find(
      id => cornerstoneViewportService.getCornerstoneViewport(id)?.type === 'volume3d'
    );
    return (
      viewportId &&
      cornerstoneViewportService.getRenderState(viewportId)?.committed?.sourceDisplaySetId
    );
  });

/** Every planar pane of the source draws the SEG read-only, and the 3D pane lists it. */
async function expectSEGReadOnlyOnSource(page: Page, sourceUID: string, segUID: string) {
  await expect
    .poll(
      async () =>
        (await panesOfSource(page, sourceUID)).map(pane => ({
          viewportId: pane.viewportId,
          segmentations: pane.segmentations.map(row => ({
            collectionId: row.collectionId,
            mode: row.mode,
            readOnly: row.readOnly,
            // A 3D pane draws a segmentation as surfaces, checked on its own.
            wouldDraw: pane.viewportType === 'volume3d' ? undefined : row.wouldDraw,
          })),
        })),
      { timeout: 60_000 }
    )
    .toEqual(
      (await panesOfSource(page, sourceUID)).map(pane => ({
        viewportId: pane.viewportId,
        segmentations: [
          {
            collectionId: segUID,
            mode: 'view',
            readOnly: true,
            wouldDraw: pane.viewportType === 'volume3d' ? undefined : true,
          },
        ],
      }))
    );
}

test.describe('a SEG opened in 3D four up', () => {
  test.beforeEach(async ({ page }) => {
    await visitStudy(page, MPR_STUDY_UID, 'viewer', 2000);
  });

  test('Load shows it read-only on the three planes and as surfaces in 3D', async ({
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await mainToolbarPageObject.layoutSelection.threeDFourUp.click();
    await attemptAction(() => reduce3DViewportSize(page), 10, 100);
    await waitForViewportsRendered(page, { timeout: RENDER_TIMEOUT });
    await checkForGridScreenshot({
      page,
      viewportPageObject,
      screenshotPath: screenShotPaths.segReadOnlyIn3DFourUp.beforeSEG,
    });

    const firstCT = await sourceIn3D(page);
    expect(firstCT).toBeTruthy();
    // The SEG brings its own CT into the four panes. The 3D pane fits it again, and draws a frame
    // for each part of it that arrives. Make it small again: a large frame takes seconds without
    // a graphics card, and the SEG waits for each of them.
    const reduceNewSource = async () => {
      await expect
        .poll(async () => ![undefined, firstCT].includes(await sourceIn3D(page)), {
          timeout: 60_000,
        })
        .toBe(true);
      await reduce3DViewportSize(page);
    };
    await leftPanelPageObject.loadSeriesByModality('SEG');
    await Promise.all([
      expect(DOMOverlayPageObject.viewport.openedBadges).toContainText('SEG · Read only', {
        timeout: 60_000,
      }),
      reduceNewSource(),
    ]);
    await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);

    const segUID = await getDisplaySetUID(page, { modality: 'SEG' });
    const panes = await Promise.all(
      (await getPaneIds(page)).map(viewportId => getPaneFindings(page, viewportId))
    );
    const [{ sourceDisplaySetUID: ctUID }] = panes;
    const review = panes.find(pane => pane.openedDisplaySetUID === segUID);
    for (const { viewportId, segmentations } of panes) {
      expect(segmentations).toHaveLength(viewportId === review.viewportId ? 1 : 0);
    }
    await DOMOverlayPageObject.viewport.openedBadge(review.viewportId).load.click();
    await expect(DOMOverlayPageObject.viewport.openedBadges).toHaveCount(0);
    await expectSEGReadOnlyOnSource(page, ctUID, segUID);
    const [threeD] = (await panesOfSource(page, ctUID)).filter(
      pane => pane.viewportType === 'volume3d'
    );
    await expect
      .poll(async () => (await getPaneFindings(page, threeD.viewportId)).segmentations[0], {
        message: 'The 3D pane draws the read-only SEG as surfaces',
        timeout: 60_000,
      })
      .toMatchObject({ representation: 'Surface', visible: true, wouldDraw: true });

    await waitForViewportsRendered(page, { timeout: RENDER_TIMEOUT });
    await expectLabelmapOnThreePlanes(page, segUID);
  });
});

test.describe('a SEG opened in one viewport of a 3x2 grid made from 3D four up', () => {
  test.beforeEach(async ({ page }) => {
    await visitStudy(page, SEG_STUDY_UID, 'viewer', 2000);
  });

  test('opens in the chosen viewport alone, and Load shows it on the panes of its CT in their orientations', async ({
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await mainToolbarPageObject.layoutSelection.threeDFourUp.click();
    await waitForViewportsRendered(page, { timeout: RENDER_TIMEOUT });

    await mainToolbarPageObject.layoutSelection.grid(3, 2).click();
    await expect(viewportPageObject.panes).toHaveCount(6);
    await waitForViewportsRendered(page, { timeout: RENDER_TIMEOUT });

    const paneIds = await getPaneIds(page);
    const target = paneIds[2];
    const viewsBefore = new Map<string, number[] | undefined>();
    for (const viewportId of paneIds) {
      const pane = await getPaneFindings(page, viewportId);
      if (pane && viewportId !== target && pane.viewportType === 'planar') {
        viewsBefore.set(viewportId, (await getPaneView(page, viewportId)).viewPlaneNormal);
      }
    }
    expect(viewsBefore.size).toBeGreaterThan(0);

    await viewportPageObject.getNthLocator(2).click();
    await expect(viewportPageObject.getNthLocator(2)).toHaveAttribute('data-is-active', 'true');

    await leftPanelPageObject.loadSeriesByModality('SEG');
    const badge = DOMOverlayPageObject.viewport.openedBadge(target);
    await expect(badge.locator).toContainText('SEG · Read only', { timeout: 60_000 });
    // Only the pane that opened the SEG shows a badge.
    await expect(DOMOverlayPageObject.viewport.openedBadges).toHaveCount(1);
    await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);

    const segUID = await getDisplaySetUID(page, { modality: 'SEG' });
    const ctUID = (await getPaneFindings(page, target)).sourceDisplaySetUID;
    expect(await getPaneFindings(page, target)).toMatchObject({
      openedDisplaySetUID: segUID,
      editing: false,
    });
    for (const { viewportId, segmentations } of await panesOfSource(page, ctUID)) {
      expect(segmentations).toHaveLength(viewportId === target ? 1 : 0);
    }
    await badge.load.click();
    await expect(DOMOverlayPageObject.viewport.openedBadges).toHaveCount(0);
    await expectSEGReadOnlyOnSource(page, ctUID, segUID);
    await waitForViewportsRendered(page, { timeout: RENDER_TIMEOUT });

    for (const [viewportId, viewPlaneNormal] of viewsBefore) {
      expect(
        (await getPaneView(page, viewportId)).viewPlaneNormal,
        `${viewportId} keeps its orientation`
      ).toEqual(viewPlaneNormal);
    }

    await mainToolbarPageObject.layoutSelection.threeDFourUp.click();
    await expect(viewportPageObject.panes).toHaveCount(4);
    await expectSEGReadOnlyOnSource(page, ctUID, segUID);
    await waitForViewportsRendered(page, { timeout: RENDER_TIMEOUT });
    // The SEG is loaded, so every plane of the new layout draws it.
    for (const pane of await panesOfSource(page, ctUID)) {
      if (pane.viewportType === 'planar') {
        expect(
          await getColoredPixelRatio(page, pane.viewportId),
          `${pane.viewportId} draws the SEG`
        ).toBeGreaterThan(0);
      }
    }
  });
});
