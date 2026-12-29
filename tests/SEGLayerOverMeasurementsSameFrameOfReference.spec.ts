import { type Page } from '@playwright/test';

import {
  addLengthMeasurement,
  addOHIFConfiguration,
  expect,
  getViewportCanvasStats,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';

/**
 * Two reconstructions of one CT in one frame of reference (series 4 and 5, "Recon 2" and
 * "Recon 3") and a SEG made on series 5.
 */
const STUDY_INSTANCE_UID = '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785';

/** What the active viewport shows: series numbers, viewport type, segmentations, measurements. */
async function getActiveViewportState(page: Page) {
  return page.evaluate(() => {
    const services = (window as any).services;
    const { viewportGridService, displaySetService, segmentationService, measurementService } =
      services;
    const viewportId = viewportGridService.getActiveViewportId();
    const viewport = viewportGridService.getState().viewports.get(viewportId);
    const displaySets = (viewport?.displaySetInstanceUIDs || []).map(uid =>
      displaySetService.getDisplaySetByUID(uid)
    );
    const seriesUIDToNumber = new Map(
      displaySetService
        .getActiveDisplaySets()
        .map(displaySet => [displaySet.SeriesInstanceUID, String(displaySet.SeriesNumber)])
    );

    return {
      seriesNumbers: displaySets.map(displaySet => String(displaySet?.SeriesNumber)),
      viewportType: viewport?.viewportOptions?.viewportType,
      segmentationCount: segmentationService.getSegmentationRepresentations(viewportId).length,
      measurementSeriesNumbers: measurementService
        .getMeasurements()
        .map(measurement => seriesUIDToNumber.get(measurement.referenceSeriesUID)),
    };
  });
}

/**
 * Checks that the SEG is painted: hiding it must change the pixels of the viewport canvas. The
 * labelmap is drawn on the same canvas as the image, so there is no element to look for.
 */
async function expectSegmentationIsPainted(page: Page) {
  await waitForViewportsRendered(page);
  const viewportId = await page.evaluate(() =>
    (window as any).services.viewportGridService.getActiveViewportId()
  );
  /** The SEG may not reach the slice shown, so go to its first segment, without the highlight. */
  await page.evaluate(viewportId => {
    const { segmentationService } = (window as any).services;
    const [{ segmentationId, segments }] =
      segmentationService.getSegmentationRepresentations(viewportId);
    const segmentIndex = Number(Object.keys(segments)[0]);
    segmentationService.jumpToSegmentCenter(
      segmentationId,
      segmentIndex,
      viewportId,
      undefined,
      false
    );
  }, viewportId);
  await waitForViewportsRendered(page);

  const canvasDigest = async () => (await getViewportCanvasStats({ page, viewportId })).digest;
  const digestWithSegmentation = await canvasDigest();

  await page.evaluate(viewportId => {
    const { segmentationService } = (window as any).services;
    segmentationService
      .getSegmentationRepresentations(viewportId)
      .forEach(({ segmentationId, type }) =>
        segmentationService.toggleSegmentationRepresentationVisibility(viewportId, {
          segmentationId,
          type,
        })
      );
  }, viewportId);

  await expect
    .poll(canvasDigest, { message: 'Expected hiding the SEG to change the viewport' })
    .not.toBe(digestWithSegmentation);
}

test.beforeEach(async ({ page }) => {
  await addOHIFConfiguration(page, { disableConfirmationPrompts: true });
  await visitStudy(page, STUDY_INSTANCE_UID, 'viewer', 2000);
});

test('adds a SEG made on another series of the frame of reference as a layer over measurements', async ({
  page,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  await leftPanelPageObject.loadSeriesBySeriesNumber(4);
  await waitForViewportsRendered(page);
  await addLengthMeasurement(page, { firstClick: [200, 200], secondClick: [300, 260] });

  await expect
    .poll(() => getActiveViewportState(page))
    .toMatchObject({
      seriesNumbers: ['4'],
      measurementSeriesNumbers: ['4'],
    });

  await leftPanelPageObject.loadSeriesByModality('SEG');

  /**
   * The SEG is drawn over series 4, which keeps the measurement in view, instead of the
   * viewport switching to series 5.
   */
  await expect
    .poll(() => getActiveViewportState(page), { timeout: 30000 })
    .toEqual({
      seriesNumbers: ['4', '300'],
      viewportType: 'volume',
      segmentationCount: 1,
      measurementSeriesNumbers: ['4'],
    });

  const activeViewport = await viewportPageObject.active;
  await expect(activeViewport.nthAnnotation(0).locator).toBeVisible();
  await expectSegmentationIsPainted(page);
});

test('hydrates a SEG on its own series when no measurement is drawn on the series shown', async ({
  page,
  leftPanelPageObject,
}) => {
  await leftPanelPageObject.loadSeriesBySeriesNumber(4);
  await waitForViewportsRendered(page);

  await leftPanelPageObject.loadSeriesByModality('SEG');

  await expect
    .poll(() => getActiveViewportState(page), { timeout: 30000 })
    .toMatchObject({
      seriesNumbers: ['5'],
      segmentationCount: 1,
      measurementSeriesNumbers: [],
    });

  await expectSegmentationIsPainted(page);
});
