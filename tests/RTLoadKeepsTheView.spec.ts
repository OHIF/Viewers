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
  countContours,
  getDisplaySetUID,
  getPaneFindings,
  getPaneView,
  getStoredSegmentationIds,
  setPaneZoom,
} from './utils/findings';

const CT_STUDY_UID = '1.3.6.1.4.1.5962.99.1.2968617883.1314880426.1493322302363.3.0';

test.describe('an RTSTRUCT opened over the CT that it references', () => {
  test.beforeEach(async ({ page, DOMOverlayPageObject, leftPanelPageObject }) => {
    await visitStudy(page, CT_STUDY_UID, 'segmentation', 2000);
    await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
    await expect(DOMOverlayPageObject.viewport.openedBadge('default').locator).toBeVisible({
      timeout: 30_000,
    });
    await waitForViewportsRendered(page);
  });

  test('Load keeps the view and unlocks the same contours', async ({
    rightPanelPageObject,
    page,
    DOMOverlayPageObject,
    viewportPageObject,
  }) => {
    const activeViewport = await viewportPageObject.active;
    await checkForViewportScreenshot({
      page,
      viewport: activeViewport,
      screenshotPath: screenShotPaths.rtLoadKeepsTheView.beforeLoad,
    });

    const rtUID = await getDisplaySetUID(page, { modality: 'RTSTRUCT' });
    const [original] = (await getPaneFindings(page, 'default')).segmentations;
    expect(original).toMatchObject({ collectionId: rtUID, readOnly: true, mode: 'view' });
    const originalContours = await countContours(page, original.segmentationId);
    expect(originalContours).toBeGreaterThan(0);

    // A user zooms in on the contours before deciding to edit them.
    await setPaneZoom(page, 'default', 4);
    await waitForViewportsRendered(page);
    const viewBeforeLoad = await getPaneView(page, 'default');

    await DOMOverlayPageObject.viewport.openedBadge('default').load.click();

    await expect(rightPanelPageObject.segmentationPanelStatus.readOnly).toHaveCount(0);
    await expect(rightPanelPageObject.segmentationPanelStatus.saveState).toHaveCount(0);
    expect(await getStoredSegmentationIds(page)).toEqual([original.segmentationId]);
    await expect
      .poll(async () => (await getPaneFindings(page, 'default')).activeSegmentationId)
      .toBe(original.segmentationId);

    const { segmentations, editing } = await getPaneFindings(page, 'default');
    expect(editing).toBe(true);
    expect(segmentations).toHaveLength(1);
    expect(segmentations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          segmentationId: original.segmentationId,
          mode: 'edit',
          readOnly: false,
          wouldDraw: true,
          representation: 'Contour',
        }),
      ])
    );
    expect(
      await checkPaint(page, {
        viewportId: 'default',
        segmentationId: original.segmentationId,
        action: 'addContour',
      })
    ).toEqual({ allowed: true });
    expect(await countContours(page, original.segmentationId)).toBe(originalContours);

    await waitForViewportsRendered(page);
    expect(await getPaneView(page, 'default'), 'Load keeps the zoom, pan and slice').toEqual(
      viewBeforeLoad
    );
    await checkForViewportScreenshot({
      page,
      viewport: activeViewport,
      screenshotPath: screenShotPaths.rtLoadKeepsTheView.loaded,
    });
  });
});
