import {
  checkForViewportScreenshot,
  expect,
  screenShotPaths,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.3671.4754.298665348758363466150039312520';
  await visitStudy(page, studyInstanceUID, 'viewer', 2000);
});

test('should render overlapping segments from SEG series 1004', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  await leftPanelPageObject.loadSeriesBySeriesNumber(1004);

  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  await expect(badge.locator).toContainText('SEG · Read only', { timeout: 30000 });
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
  await waitForViewportsRendered(page);

  const activeViewport = await viewportPageObject.active;
  // The first nonempty image (7) belongs to the third layer. The saved
  // reference image (12) includes pixels from all three SEG layers.
  const opening = await page.evaluate(() => {
    const { cornerstoneTools, cornerstone, services } = window as any;
    const viewport = services.cornerstoneViewportService.getCornerstoneViewport('default');
    if (!(viewport instanceof cornerstone.PlanarViewport)) {
      throw new Error('Expected a planar viewport');
    }
    const [seg] = cornerstoneTools.segmentation.state.getSegmentations();
    const labelmap = seg.representationData.Labelmap;
    const layers = Object.values(labelmap.labelmaps) as { imageIds: string[] }[];
    const counts = layers.map(
      layer =>
        Array.from(
          cornerstone.cache.getImage(layer.imageIds[12]).getPixelData() as ArrayLike<number>
        ).filter(value => value > 0).length
    );
    return { slice: viewport.getSliceIndex(), counts: counts.sort((a, b) => a - b) };
  });
  expect(opening).toEqual({ slice: 7, counts: [168, 3272, 33106] });
  await activeViewport.sliceNavigation.toSlice(12);

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.overlappingSegmentationRendering.overlappingSegmentsDisplayed,
  });
});
