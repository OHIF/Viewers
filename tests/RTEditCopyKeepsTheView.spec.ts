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
  getWorkingCopies,
  setPaneZoom,
} from './utils/findings';

const CT_STUDY_UID = '1.3.6.1.4.1.5962.99.1.2968617883.1314880426.1493322302363.3.0';

test.describe('an RTSTRUCT opened over the CT that it references', () => {
  test.beforeEach(async ({ page, DOMOverlayPageObject, leftPanelPageObject }) => {
    await visitStudy(page, CT_STUDY_UID, 'segmentation', 2000);
    await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
    await expect(DOMOverlayPageObject.viewport.findingsBadge('default').locator).toBeVisible({
      timeout: 30_000,
    });
    await waitForViewportsRendered(page);
  });

  test('Edit a copy keeps the view and makes the copied contours editable', async ({
    rightPanelPageObject,
    page,
    DOMOverlayPageObject,
    viewportPageObject,
  }) => {
    const activeViewport = await viewportPageObject.active;
    await checkForViewportScreenshot({
      page,
      viewport: activeViewport,
      screenshotPath: screenShotPaths.rtEditCopyKeepsTheView.beforeCopy,
    });

    const rtUID = await getDisplaySetUID(page, { modality: 'RTSTRUCT' });
    const [original] = (await getPaneFindings(page, 'default')).segmentations;
    expect(original).toMatchObject({ collectionId: rtUID, readOnly: true, mode: 'view' });
    const originalContours = await countContours(page, original.segmentationId);
    expect(originalContours).toBeGreaterThan(0);

    // A user zooms in on the contours before deciding to edit them.
    await setPaneZoom(page, 'default', 4);
    await waitForViewportsRendered(page);
    const viewBeforeCopy = await getPaneView(page, 'default');

    await DOMOverlayPageObject.viewport.findingsBadge('default').editCopy.click();

    await expect(rightPanelPageObject.segmentationPanelStatus.workingCopyState).toHaveText(
      'No changes'
    );
    const [copy] = await getWorkingCopies(page);
    expect(copy).toMatchObject({ kind: 'segmentation', sourceId: original.segmentationId });
    await expect
      .poll(async () => (await getPaneFindings(page, 'default')).activeSegmentationId)
      .toBe(copy.id);

    const { segmentations, editing } = await getPaneFindings(page, 'default');
    expect(editing).toBe(true);
    expect(segmentations).toHaveLength(1);
    expect(segmentations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          segmentationId: copy.id,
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
        segmentationId: copy.id,
        action: 'addContour',
      })
    ).toEqual({ allowed: true });
    expect(
      (
        await checkPaint(page, {
          viewportId: 'default',
          segmentationId: original.segmentationId,
          action: 'addContour',
        })
      ).allowed,
      'The original stays read-only while its copy is edited'
    ).toBe(false);
    // The copy has contours of its own; the original keeps its contours.
    expect(await countContours(page, copy.id)).toBe(originalContours);
    expect(await countContours(page, original.segmentationId)).toBe(originalContours);

    await waitForViewportsRendered(page);
    expect(await getPaneView(page, 'default'), 'Edit a copy keeps the zoom, pan and slice').toEqual(
      viewBeforeCopy
    );
    await checkForViewportScreenshot({
      page,
      viewport: activeViewport,
      screenshotPath: screenShotPaths.rtEditCopyKeepsTheView.editingCopy,
    });
  });
});
