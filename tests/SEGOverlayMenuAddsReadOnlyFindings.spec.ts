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
} from './utils/findings';

const STUDY_UID = '1.3.12.2.1107.5.2.32.35162.30000015050317233592200000046';
const SEG_LABEL = 'Segmentation';
// Building the MPR volumes can take longer than the 15s default.
const VOLUME_TIMEOUT = 60_000;

test.beforeEach(async ({ page, rightPanelPageObject }) => {
  await visitStudy(page, STUDY_UID, 'viewer', 2000);
  await rightPanelPageObject.toggle();
});

test('adds a SEG read-only to the viewport from the data overlay menu, keeps it through MPR, with no prompt', async ({
  rightPanelPageObject,
  page,
  DOMOverlayPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const defaultViewport = await viewportPageObject.getById('default');
  const dataOverlay = defaultViewport.overlayMenu.dataOverlay;
  await dataOverlay.toggle();
  await dataOverlay.addSegmentation(SEG_LABEL);
  await expect(dataOverlay.getOverlaySegmentationRow(SEG_LABEL)).toBeVisible();
  await dataOverlay.toggle();
  await expect(dataOverlay.menu).not.toBeVisible();

  const segUID = await getDisplaySetUID(page, { modality: 'SEG' });
  await expect(DOMOverlayPageObject.viewport.findingsBadge('default').locator).toContainText(
    'SEG · Read only',
    { timeout: 30_000 }
  );
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
  // The overlay is read-only until it is loaded, from the badge or from the panel.
  await expect(rightPanelPageObject.segmentationPanelStatus.load.button).toBeVisible();
  const pane = await getPaneFindings(page, 'default');
  expect(pane.collections).toMatchObject({ [segUID]: 'view' });
  expect(pane.segmentations).toEqual([
    expect.objectContaining({ collectionId: segUID, readOnly: true, wouldDraw: true }),
  ]);

  // The first image, which the 5.x baseline shows: the overlay leaves the images as they are.
  await defaultViewport.sliceNavigation.toFirstSlice();
  await checkForViewportScreenshot({
    page,
    viewport: defaultViewport,
    screenshotPath: screenShotPaths.segOverlayMenuAddsReadOnlyFindings.beforeMPR,
  });
  // The middle image crosses the brain, where the SEG has segments to draw.
  await defaultViewport.sliceNavigation.toSlice(64);
  expect(await getColoredPixelRatio(page, 'default')).toBeGreaterThan(0);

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
          mpr?.segmentations.some(row => row.collectionId === segUID && row.wouldDraw)
        ).length;
      },
      {
        message: 'An MPR plane draws the SEG chosen from the overlay menu',
        timeout: VOLUME_TIMEOUT,
      }
    )
    .toBeGreaterThan(0);
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
  await expectLabelmapOnThreePlanes(page, segUID);
});

test('in MPR, adds a SEG from the data overlay menu to that plane alone', async ({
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
    screenshotPath: screenShotPaths.segOverlayMenuAddsReadOnlyFindings.beforeOverlay,
  });

  const axialViewport = await viewportPageObject.getById('mpr-axial');
  await axialViewport.pane.hover();
  const dataOverlay = axialViewport.overlayMenu.dataOverlay;
  await dataOverlay.toggle();
  await dataOverlay.addSegmentation(SEG_LABEL);
  await expect(dataOverlay.getOverlaySegmentationRow(SEG_LABEL)).toBeVisible();
  await dataOverlay.toggle();
  await expect(dataOverlay.menu).not.toBeVisible();

  const segUID = await getDisplaySetUID(page, { modality: 'SEG' });
  await expect(DOMOverlayPageObject.viewport.findingsBadge('mpr-axial').locator).toContainText(
    'SEG · Read only',
    { timeout: 30_000 }
  );
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
  await expect
    .poll(async () => (await getPaneFindings(page, 'mpr-axial')).segmentations)
    .toEqual([expect.objectContaining({ collectionId: segUID, readOnly: true, wouldDraw: true })]);
  await waitForViewportsRendered(page, { timeout: VOLUME_TIMEOUT });
  expect(await getColoredPixelRatio(page, 'mpr-axial')).toBeGreaterThan(0);
  // The other planes draw the same images, and nothing of the SEG.
  for (const viewportId of ['mpr-sagittal', 'mpr-coronal']) {
    expect((await getPaneFindings(page, viewportId)).segmentations).toEqual([]);
    expect(await getColoredPixelRatio(page, viewportId)).toBe(0);
  }

  await DOMOverlayPageObject.viewport.findingsBadge('mpr-axial').load.click();
  await expect(DOMOverlayPageObject.viewport.findingsBadges).toHaveCount(0);
  for (const viewportId of ['mpr-axial', 'mpr-sagittal', 'mpr-coronal']) {
    await expect
      .poll(async () => (await getPaneFindings(page, viewportId)).segmentations)
      .toEqual([
        expect.objectContaining({
          collectionId: segUID,
          readOnly: true,
          mode: 'view',
          wouldDraw: true,
        }),
      ]);
  }
  await waitForViewportsRendered(page, { timeout: VOLUME_TIMEOUT });
  await expectLabelmapOnThreePlanes(page, segUID);
});
