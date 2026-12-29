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
  getDisplaySetUID,
  getPaneFindings,
  getPaneIds,
  getStoredSegmentationIds,
} from './utils/findings';

const studyUID = '1.3.6.1.4.1.5962.99.1.2968617883.1314880426.1493322302363.3.0';
const timeout = 60_000;

for (const fromMPR of [false, true]) {
  test(
    fromMPR ? 'opens an RT structure set in MPR' : 'keeps an RT structure set visible through MPR',
    async ({
      page,
      DOMOverlayPageObject,
      leftPanelPageObject,
      mainToolbarPageObject,
      rightPanelPageObject,
      viewportPageObject,
    }) => {
      await visitStudy(page, studyUID, 'viewer', 2000);
      await rightPanelPageObject.toggle();
      const layout = mainToolbarPageObject.layoutSelection;
      const checkGrid = async () => {
        await expect(viewportPageObject.panes).toHaveCount(3);
        await waitForViewportsRendered(page, { timeout });
        // A read-only structure set now projects its contours onto the two
        // reformatted planes too. Wait for those paths, which follow the images.
        const [axial, ...otherPlanes] = await viewportPageObject.getAll();
        await expect(axial.svg('path')).toHaveCount(13, { timeout });
        for (const pane of otherPlanes) {
          await expect(pane.svg('path').first()).toBeVisible({ timeout });
          await expect.poll(() => pane.svg('path').count(), { timeout }).toBeGreaterThan(10);
        }
      };
      if (fromMPR) {
        await layout.MPR.click();
        await expect(viewportPageObject.panes).toHaveCount(3);
        await waitForViewportsRendered(page, { timeout });
        await checkForGridScreenshot({
          page,
          viewportPageObject,
          screenshotPath: screenShotPaths.rtReadOnlyAcrossLayouts.mprBeforeRT,
        });
      }
      await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
      await expect(DOMOverlayPageObject.viewport.openedBadges).toHaveCount(1, { timeout });
      await expect(DOMOverlayPageObject.viewport.openedBadges).toContainText(
        'RTSTRUCT · Read only'
      );
      await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
      const id = await getDisplaySetUID(page, { modality: 'RTSTRUCT' });
      const assertReview = async () => {
        for (const viewportId of await getPaneIds(page)) {
          await expect
            .poll(async () => (await getPaneFindings(page, viewportId))?.segmentations, { timeout })
            .toEqual([
              expect.objectContaining({
                collectionId: id,
                mode: 'view',
                readOnly: true,
                visible: true,
                representation: 'Contour',
              }),
            ]);
        }
        expect(await getStoredSegmentationIds(page)).toEqual([id]);
      };
      if (fromMPR) {
        // Only the plane that opened the structure set shows it, until Load.
        const planes = await Promise.all(
          (await getPaneIds(page)).map(viewportId => getPaneFindings(page, viewportId))
        );
        expect(planes.map(plane => plane.segmentations.length).sort()).toEqual([0, 0, 1]);
        const review = planes.find(plane => plane.openedDisplaySetUID === id);
        expect(review.segmentations).toHaveLength(1);
        await DOMOverlayPageObject.viewport.openedBadge(review.viewportId).load.click();
        await expect(DOMOverlayPageObject.viewport.openedBadges).toHaveCount(0);
      } else {
        await assertReview();
        await waitForViewportsRendered(page);
        await checkForViewportScreenshot({
          page,
          viewport: await viewportPageObject.active,
          screenshotPath: screenShotPaths.rtReadOnlyAcrossLayouts.beforeMPR,
        });
        await layout.MPR.click();
      }
      await expect(viewportPageObject.panes).toHaveCount(3);
      await assertReview();
      await checkGrid();
      await layout.axialPrimary.click();
      await checkGrid();
      await assertReview();
    }
  );
}
