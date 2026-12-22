import {
  checkForViewportScreenshot,
  expect,
  screenShotPaths,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';
import { checkPaint, getDisplaySetUID, getPaneFindings, getPaneView } from './utils/findings';

const PET_CT_STUDY_UID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';

test.describe('an RTSTRUCT opened over the PET that it was drawn on', () => {
  test.beforeEach(
    async ({ page, DOMOverlayPageObject, leftPanelPageObject, rightPanelPageObject }) => {
      await visitStudy(page, PET_CT_STUDY_UID, 'viewer', 2000);
      await rightPanelPageObject.toggle();
      await leftPanelPageObject.loadSeriesByDescription('AC192');
      await waitForViewportsRendered(page);
      await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
      await expect(DOMOverlayPageObject.viewport.findingsBadge('default').locator).toBeVisible({
        timeout: 30_000,
      });
      await waitForViewportsRendered(page);
    }
  );

  test('draws its contours read-only with no prompt and jumps to a structure', async ({
    page,
    DOMOverlayPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
    await expect(badge.locator).toContainText('RTSTRUCT · Read only');
    await expect(badge.load.button).toBeVisible();
    await expect(badge.close.button).toBeVisible();
    await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);

    const { panel } = rightPanelPageObject.noToolsSegmentationPanel;
    await expect(panel.getSegmentLabels()).toHaveText([
      'Threshold',
      'Big Sphere',
      'Small Sphere',
      'Large Box',
    ]);
    await expect(rightPanelPageObject.segmentationPanelStatus.readOnly).toContainText(
      'Read-only RTSTRUCT'
    );

    const rtUID = await getDisplaySetUID(page, { modality: 'RTSTRUCT' });
    const petUID = await getDisplaySetUID(page, { modality: 'PT', description: 'AC192' });
    const pane = await getPaneFindings(page, 'default');
    expect(pane).toMatchObject({
      sourceDisplaySetUID: petUID,
      openedDisplaySetUID: rtUID,
      editing: false,
      collections: { [rtUID]: 'view' },
    });
    expect(pane.segmentations).toEqual([
      expect.objectContaining({
        collectionId: rtUID,
        mode: 'view',
        readOnly: true,
        visible: true,
        wouldDraw: true,
        representation: 'Contour',
      }),
    ]);
    const [{ segmentationId }] = pane.segmentations;
    expect(
      (await checkPaint(page, { viewportId: 'default', segmentationId, action: 'addContour' }))
        .allowed,
      'An RTSTRUCT under review must refuse new contours'
    ).toBe(false);

    const activeViewport = await viewportPageObject.active;
    // The contour of the box crosses the first slice.
    await expect(activeViewport.svg('path').first()).toBeVisible();
    await checkForViewportScreenshot({
      page,
      viewport: activeViewport,
      screenshotPath: screenShotPaths.rtOpensReadOnlyContours.openedReadOnly,
    });

    await panel.segmentByText('Small Sphere').click();
    await expect.poll(async () => (await getPaneView(page, 'default')).sliceIndex).not.toBe(0);
    await waitForViewportsRendered(page);
    // The threshold outline, both spheres and the box cross the slice of the small sphere.
    await expect(activeViewport.svg('path')).toHaveCount(4);
    await checkForViewportScreenshot({
      page,
      viewport: activeViewport,
      screenshotPath: screenShotPaths.rtOpensReadOnlyContours.jumpToStructure,
    });
  });
});
