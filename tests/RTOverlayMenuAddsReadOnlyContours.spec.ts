import {
  checkForGridScreenshot,
  expect,
  screenShotPaths,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';
import { getDisplaySetUID, getPaneFindings, getPaneIds } from './utils/findings';

const CT_STUDY_UID = '1.3.6.1.4.1.5962.99.1.2968617883.1314880426.1493322302363.3.0';
const PET_CT_STUDY_UID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
const CT_RT_LABEL = 'ARIA RadOnc Structure Sets';
// Building the MPR volumes of this large CT can take longer than the 15s default.
const VOLUME_TIMEOUT = 60_000;

test.describe('an RTSTRUCT of a CT', () => {
  test.beforeEach(async ({ page }) => {
    await visitStudy(page, CT_STUDY_UID, 'viewer', 2000);
  });

  test('is added read-only from the data overlay menu and kept through MPR, with no prompt', async ({
    page,
    DOMOverlayPageObject,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    await rightPanelPageObject.toggle();
    const dataOverlay = (await viewportPageObject.getById('default')).overlayMenu.dataOverlay;
    await dataOverlay.toggle();
    await dataOverlay.addSegmentation(CT_RT_LABEL);
    await expect(dataOverlay.getOverlaySegmentationRow(CT_RT_LABEL)).toBeVisible();
    await dataOverlay.toggle();
    await expect(dataOverlay.menu).not.toBeVisible();

    const rtUID = await getDisplaySetUID(page, { modality: 'RTSTRUCT' });
    await expect(DOMOverlayPageObject.viewport.findingsBadge('default').locator).toContainText(
      'RTSTRUCT · Read only',
      { timeout: 30_000 }
    );
    await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
    await expect
      .poll(async () => (await getPaneFindings(page, 'default')).segmentations)
      .toEqual([
        expect.objectContaining({
          collectionId: rtUID,
          mode: 'view',
          readOnly: true,
          wouldDraw: true,
          representation: 'Contour',
        }),
      ]);
    await waitForViewportsRendered(page);
    await checkForGridScreenshot({
      page,
      viewportPageObject,
      screenshotPath: screenShotPaths.rtOverlayMenuAddsReadOnlyContours.beforeMPR,
    });

    await mainToolbarPageObject.layoutSelection.MPR.click();
    await expect(viewportPageObject.panes).toHaveCount(3);
    await waitForViewportsRendered(page, { timeout: VOLUME_TIMEOUT });
    // The finding chosen for the viewport stays on the images after the layout change.
    await expect
      .poll(
        async () => {
          const panes = await Promise.all(
            (await getPaneIds(page)).map(viewportId => getPaneFindings(page, viewportId))
          );
          return panes.filter(mpr =>
            mpr?.segmentations.some(row => row.collectionId === rtUID && row.wouldDraw)
          ).length;
        },
        {
          message: 'An MPR plane draws the RTSTRUCT chosen from the overlay menu',
          timeout: VOLUME_TIMEOUT,
        }
      )
      .toBeGreaterThan(0);
    await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
    await checkForGridScreenshot({
      page,
      viewportPageObject,
      screenshotPath: screenShotPaths.rtOverlayMenuAddsReadOnlyContours.afterMPR,
    });
  });

  test('in MPR, is added from the data overlay menu to that plane alone', async ({
    page,
    DOMOverlayPageObject,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await mainToolbarPageObject.layoutSelection.MPR.click();
    await expect(viewportPageObject.panes).toHaveCount(3);
    await waitForViewportsRendered(page, { timeout: VOLUME_TIMEOUT });
    await checkForGridScreenshot({
      page,
      viewportPageObject,
      screenshotPath: screenShotPaths.rtOverlayMenuAddsReadOnlyContours.beforeOverlay,
    });

    const sagittalViewport = await viewportPageObject.getById('mpr-sagittal');
    await sagittalViewport.pane.hover();
    const dataOverlay = sagittalViewport.overlayMenu.dataOverlay;
    await dataOverlay.toggle();
    await dataOverlay.addSegmentation(CT_RT_LABEL);
    await expect(dataOverlay.getOverlaySegmentationRow(CT_RT_LABEL)).toBeVisible();
    await dataOverlay.toggle();
    await expect(dataOverlay.menu).not.toBeVisible();

    const rtUID = await getDisplaySetUID(page, { modality: 'RTSTRUCT' });
    await expect(DOMOverlayPageObject.viewport.findingsBadge('mpr-sagittal').locator).toContainText(
      'RTSTRUCT · Read only',
      { timeout: 30_000 }
    );
    await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
    await expect
      .poll(async () => (await getPaneFindings(page, 'mpr-sagittal')).segmentations)
      .toEqual([expect.objectContaining({ collectionId: rtUID, readOnly: true, mode: 'view' })]);
    // The other planes draw the same images, and nothing of the RTSTRUCT.
    for (const viewportId of ['mpr-axial', 'mpr-coronal']) {
      expect((await getPaneFindings(page, viewportId)).segmentations).toEqual([]);
      await expect((await viewportPageObject.getById(viewportId)).svg('path')).toHaveCount(0);
    }

    await DOMOverlayPageObject.viewport.findingsBadge('mpr-sagittal').load.click();
    await expect(DOMOverlayPageObject.viewport.findingsBadges).toHaveCount(0);
    for (const viewportId of ['mpr-axial', 'mpr-coronal']) {
      await expect
        .poll(async () => (await getPaneFindings(page, viewportId)).segmentations)
        .toEqual([
          expect.objectContaining({
            collectionId: rtUID,
            readOnly: true,
            mode: 'view',
            wouldDraw: true,
          }),
        ]);
    }
  });
});

test.describe('an RTSTRUCT drawn on a PET', () => {
  test.beforeEach(async ({ page }) => {
    await visitStudy(page, PET_CT_STUDY_UID, 'segmentation', 2000);
  });

  test('draws read-only over a CT of the same frame of reference that it does not reference', async ({
    page,
    DOMOverlayPageObject,
    viewportPageObject,
  }) => {
    const defaultViewport = await viewportPageObject.getById('default');
    const dataOverlay = defaultViewport.overlayMenu.dataOverlay;
    await dataOverlay.toggle();
    await dataOverlay.addSegmentation('Contours on PET');
    await expect(dataOverlay.getOverlaySegmentationRow('Contours on PET')).toBeVisible();
    await dataOverlay.toggle();
    await expect(dataOverlay.menu).not.toBeVisible();

    const rtUID = await getDisplaySetUID(page, { modality: 'RTSTRUCT' });
    await expect(DOMOverlayPageObject.viewport.findingsBadge('default').locator).toContainText(
      'RTSTRUCT · Read only',
      { timeout: 30_000 }
    );
    await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
    const pane = await getPaneFindings(page, 'default');
    const referencedPET = await getDisplaySetUID(page, { modality: 'PT', description: 'AC192' });
    expect(pane.sourceDisplaySetUID, 'The CT, not the PET that the RTSTRUCT references').not.toBe(
      referencedPET
    );
    expect(pane.segmentations).toEqual([
      expect.objectContaining({ collectionId: rtUID, readOnly: true, wouldDraw: true }),
    ]);

    await defaultViewport.sliceNavigation.toFirstSlice();
    await expect(defaultViewport.svg('path').first()).toBeVisible();
    await checkForGridScreenshot({
      page,
      viewportPageObject,
      screenshotPath: screenShotPaths.rtOverlayMenuAddsReadOnlyContours.overlayFirstImage,
    });

    await defaultViewport.sliceNavigation.toSlice(23);
    await expect(defaultViewport.svg('path').first()).toBeVisible();
    await checkForGridScreenshot({
      page,
      viewportPageObject,
      screenshotPath: screenShotPaths.rtOverlayMenuAddsReadOnlyContours.overlayMiddleImage,
    });
  });
});
