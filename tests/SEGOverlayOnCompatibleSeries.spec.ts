import {
  getViewportCanvasStats,
  test,
  visitStudy,
  expect,
  waitForViewportsRendered,
} from './utils';
import {
  getPaneFindings,
  getColoredPixelRatio,
  getDisplaySetUID,
  getPaneView,
} from './utils/findings';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.3671.4754.298665348758363466150039312520';
  const mode = 'segmentation';
  await visitStudy(page, studyInstanceUID, mode, 2000);
});

test('adds a T2 segmentation to the compatible ADC series without changing the selected background', async ({
  page,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  await leftPanelPageObject.loadSeriesByDescription('Apparent Diffusion Coefficient');

  const dataOverlayPageObject = (await viewportPageObject.getById('default')).overlayMenu
    .dataOverlay;
  await dataOverlayPageObject.toggle();

  await waitForViewportsRendered(page);
  const adc = await getDisplaySetUID(page, {
    modality: 'MR',
    description: 'Apparent Diffusion Coefficient',
  });
  const before = await getPaneView(page, 'default');
  const first = await getViewportCanvasStats({ page });
  expect(first.nonBlackRatio).toBeGreaterThan(0.1);
  expect(first.coloredRatio).toBe(0);

  await dataOverlayPageObject.addSegmentation('T2 Weighted Axial Segmentations');

  await expect(dataOverlayPageObject.overlaySegmentationRows).toHaveText([
    'T2 WEIGHTED AXIAL SEGMENTATIONS',
  ]);
  await expect
    .poll(async () => (await getPaneFindings(page, 'default'))?.segmentations, { timeout: 30_000 })
    .toEqual([expect.objectContaining({ mode: 'view', readOnly: true, wouldDraw: true })]);
  expect((await getPaneFindings(page, 'default')).sourceDisplaySetUID).toBe(adc);

  // Hide the overlay menu.
  await dataOverlayPageObject.toggle();

  await waitForViewportsRendered(page);

  expect(await getPaneView(page, 'default')).toEqual(before);
  expect(await getViewportCanvasStats({ page })).toEqual(first);

  const { sliceNavigation } = await viewportPageObject.getById('default');
  await sliceNavigation.toSlice(12);
  await expect.poll(() => getColoredPixelRatio(page, 'default')).toBeGreaterThan(0.01);
  expect((await getPaneFindings(page, 'default')).sourceDisplaySetUID).toBe(adc);

  await sliceNavigation.toSlice(before.sliceIndex);
  await expect.poll(() => getViewportCanvasStats({ page })).toEqual(first);
});
