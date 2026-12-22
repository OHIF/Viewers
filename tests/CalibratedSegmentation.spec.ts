import type { Page } from '@playwright/test';
import {
  expect,
  getAnnotationStats,
  getSegmentStats,
  roundNumbers,
  test,
  visitStudy,
  visitStudyOptions,
  waitForViewportsRendered,
} from './utils';
import type { MainToolbarPageObject } from './pages/MainToolbarPageObject';
import type { RightPanelPageObject } from './pages/RightPanelPageObject';
import type { IViewportPageObject, ViewportPageObject } from './pages/ViewportPageObject';
import type { SegmentStat } from './utils/getSegmentStats';

// Two radiographs without a pixel spacing: images measured one by one, 1 mm a pixel until
// calibrated.
const radiographStudy = '1.2.276.0.7230010.3.1.2.2155604110.4180.1021041295.21';
// A sagittal head MR of 128 images: a volume, which keeps the spacing of its grid when one of its
// slices is calibrated.
const volumeStudy = '1.3.12.2.1107.5.2.32.35162.30000015050317233592200000046';

const brushStroke = { start: { x: 0.45, y: 0.45 }, end: { x: 0.55, y: 0.5 } };
const smallBrushStroke = { start: { x: 0.5, y: 0.45 }, end: { x: 0.51, y: 0.45 } };
// Clear of the painted segment and of the stats card over the right of the viewport.
const calibrationLine = { start: { x: 0.2, y: 0.8 }, end: { x: 0.4, y: 0.8 } };

const statNamed = (stats: SegmentStat[], name: string) => stats.find(stat => stat.name === name);

/** The stored statistics of segment 1 of the only segmentation, as the panel reads them. */
const readNamedStats = (page: Page) =>
  page.evaluate(
    () =>
      (window as any).services.segmentationService.getSegmentations()[0]?.segments[1]?.cachedStats
        ?.namedStats as Record<string, SegmentStat> | undefined
  );

/** Draws a calibration line. Its item in the More tools menu has no page object yet. */
async function drawCalibrationLine(
  page: Page,
  mainToolbarPageObject: MainToolbarPageObject,
  viewport: IViewportPageObject
) {
  await mainToolbarPageObject.moreTools.click();
  await page.getByRole('menuitem').and(page.getByTestId('CalibrationLine')).click();
  await viewport.normalizedDragAt(calibrationLine);
}

/**
 * The notifications the viewer asks for from now on. The e2e build draws no toasts
 * (`UINotificationService.show` returns early under TEST_ENV), so the request is read instead.
 */
async function recordNotifications(page: Page) {
  await page.evaluate(() => {
    const win = window as any;
    const service = win.services.uiNotificationService;
    const show = service.show.bind(service);
    win.__notifications = [];
    service.show = (notification: unknown) => {
      win.__notifications.push(notification);
      return show(notification);
    };
  });
  return () =>
    page.evaluate(
      () => (window as any).__notifications as { title: string; message: string; type: string }[]
    );
}

/** Resolves when Cornerstone next finishes a search for the largest bidirectional of a segment. */
function waitForBidirectionalSearch(page: Page) {
  return page.evaluate(
    () =>
      new Promise<void>(resolve => {
        const { eventTarget, Enums } = (window as any).cornerstone;
        const listener = (evt: CustomEvent<{ type: string; progress: number }>) => {
          if (
            evt.detail?.type === 'Computing Largest Bidirectional' &&
            evt.detail.progress === 100
          ) {
            eventTarget.removeEventListener(Enums.Events.WEB_WORKER_PROGRESS, listener);
            resolve();
          }
        };
        eventTarget.addEventListener(Enums.Events.WEB_WORKER_PROGRESS, listener);
      })
  );
}

/** Adds a labelmap in the active pane and paints segment 1 with a brush stroke. */
async function paintSegment(
  rightPanelPageObject: RightPanelPageObject,
  viewportPageObject: ViewportPageObject,
  { openPanel = false } = {}
) {
  const labelMapPanel = rightPanelPageObject.labelMapSegmentationPanel;
  if (openPanel) {
    await labelMapPanel.menuButton.click();
  }
  await labelMapPanel.addSegmentationButton.click();
  await expect(labelMapPanel.panel.rows, 'Expected the default segment row').toHaveCount(1);
  await labelMapPanel.tools.brush.click();
  await (await viewportPageObject.active).normalizedDragAt(brushStroke);
}

test.describe('Statistics of a segment on a calibrated radiograph', () => {
  test.beforeEach(async ({ page, rightPanelPageObject, viewportPageObject }) => {
    // The viewer mode has the Calibration line; this customization lets it paint labelmaps.
    await visitStudyOptions(page, radiographStudy, {
      mode: 'viewer',
      customization: 'segmentation/segmentationEditing',
      delay: 2000,
    });
    await waitForViewportsRendered(page);
    await paintSegment(rightPanelPageObject, viewportPageObject, { openPanel: true });
  });

  test('gives the area of the painted pixels, and the calibrated area after a calibration line', async ({
    page,
    DOMOverlayPageObject,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const segment = rightPanelPageObject.labelMapSegmentationPanel.panel.nthSegment(0);
    const activeViewport = await viewportPageObject.active;

    // An image is a plane: an area, in 1 mm pixels without a pixel spacing, and no volume.
    const before = await getSegmentStats({ page, segmentIndex: 1 });
    const count = statNamed(before, 'count').value as number;
    expect(statNamed(before, 'area')).toMatchObject({ label: 'Area', unit: 'mm²', value: count });
    expect(statNamed(before, 'volume'), 'Expected no volume of a plane').toBeUndefined();
    await segment.stats.open();
    await expect(segment.stats.labels.filter({ hasText: /^Area$/ })).toHaveCount(1);
    await expect(segment.stats.labels.filter({ hasText: /^Volume$/ })).toHaveCount(0);
    await expect(segment.stats.unit('Area')).toHaveText('mm²');
    await segment.stats.close();

    // The calibration line measures its length; the user says it is twice that.
    await drawCalibrationLine(page, mainToolbarPageObject, activeViewport);
    const { input } = DOMOverlayPageObject.dialog;
    await expect(input.locator).toBeVisible();
    const measured = Number(await input.locator.inputValue());
    expect(measured).toBeGreaterThan(0);
    await input.fillAndSave(String(measured * 2));

    // The calibration makes the old numbers wrong at once, then measures the segment again. The
    // line was twice the length the dialog showed, to its two decimals: a pixel is four times
    // its old area, to that rounding.
    await expect.poll(() => readNamedStats(page).then(stats => stats?.area?.unit)).toBe('mm² User');
    const after = await getSegmentStats({ page, segmentIndex: 1 });
    expect(statNamed(after, 'count').value).toBe(count);
    expect((statNamed(after, 'area').value as number) / count).toBeCloseTo(4, 3);
    await segment.stats.open();
    await expect(segment.stats.unit('Area')).toHaveText('mm² User');
    const [areaText] = await roundNumbers(page, [statNamed(after, 'area').value]);
    await expect(segment.stats.value('Area')).toHaveText(areaText);
    await segment.stats.close();

    // The calibration itself still holds: a length along the same line is twice its old length.
    await mainToolbarPageObject.measurementTools.length.click();
    await activeViewport.normalizedDragAt(calibrationLine);
    await DOMOverlayPageObject.viewport.measurementTracking.confirm.click();
    const [{ firstTargetStats }] = await getAnnotationStats(page, { toolName: 'Length' });
    expect(firstTargetStats.unit).toBe('mm User');
    expect(firstTargetStats.length as number).toBeCloseTo(2 * measured, 0);
  });

  test('shows the bidirectional of the segment as its annotation measures it, in the calibration', async ({
    page,
    DOMOverlayPageObject,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const { stats } = rightPanelPageObject.labelMapSegmentationPanel.panel.nthSegment(0);
    const activeViewport = await viewportPageObject.active;
    // The text of the bidirectional on the image: its lines `L: <length> <unit>`, `W: <width> <unit>`.
    const label = activeViewport.annotationTextBoxes.filter({ hasText: /^L: / });
    const lengthAndWidth = async () => {
      const text = (await label.textContent()) ?? '';
      const match = /^L: ([\d.]+) (.+?)\s*W: ([\d.]+) (.+)$/.exec(text);
      expect(
        match,
        `Expected the length and the width on the annotation, not "${text}"`
      ).toBeTruthy();
      const [, length, unit, width] = match;
      return { unit, lengthText: `L: ${length} ${unit}`, widthText: `W: ${width} ${unit}` };
    };
    /** The length the annotation measures, unrounded. */
    const measuredLength = async () => {
      const [{ firstTargetStats }] = await getAnnotationStats(page, {
        toolName: 'SegmentBidirectional',
      });
      return firstTargetStats.length as number;
    };
    await getSegmentStats({ page, segmentIndex: 1 });

    await stats.bidirectional.compute();
    await expect(label).toHaveText(/^L: [\d.]+ mm\s*W: [\d.]+ mm$/);
    const before = await lengthAndWidth();
    const lengthBefore = await measuredLength();
    // The card says what the annotation says.
    await expect(stats.bidirectional.length).toHaveText(before.lengthText);
    await expect(stats.bidirectional.width).toHaveText(before.widthText);
    await stats.close();

    await drawCalibrationLine(page, mainToolbarPageObject, activeViewport);
    const { input } = DOMOverlayPageObject.dialog;
    await expect(input.locator).toBeVisible();
    await input.fillAndSave(String(Number(await input.locator.inputValue()) * 2));

    // The annotation measures itself again with the calibration, and the card follows it: the
    // calibrated unit and twice the length, not the millimetres of the pixel spacing.
    await expect(label).toHaveText(/^L: [\d.]+ mm User\s*W: [\d.]+ mm User$/);
    const after = await lengthAndWidth();
    expect((await measuredLength()) / lengthBefore).toBeCloseTo(2, 3);
    await stats.open();
    await expect(stats.bidirectional.length).toHaveText(after.lengthText);
    await expect(stats.bidirectional.width).toHaveText(after.widthText);
  });

  test('measures the segment again after a metadata change reloads its image', async ({ page }) => {
    const before = await getSegmentStats({ page, segmentIndex: 1 });

    const statsAtReload = await page.evaluate(() => {
      const { viewportGridService, displaySetService, segmentationService } = (window as any)
        .services;
      const [displaySetInstanceUID] = viewportGridService.getDisplaySetsUIDsForViewport(
        viewportGridService.getActiveViewportId()
      );
      displaySetService.notifyDisplaySetUpdated(displaySetInstanceUID, 'reload');
      return segmentationService.getSegmentations()[0].segments[1].cachedStats.namedStats;
    });
    expect(statsAtReload, 'Expected the statistics of the old data to go').toBeUndefined();

    // Back once the image is loaded again, with the same pixels.
    const after = await getSegmentStats({ page, segmentIndex: 1, attempts: 40 });
    expect(statNamed(after, 'count').value).toBe(statNamed(before, 'count').value);
    expect(statNamed(after, 'area')).toMatchObject({
      unit: 'mm²',
      value: statNamed(before, 'area').value,
    });
  });
});

test.describe('Statistics of a segment on a series shown as its images', () => {
  /** Reloads the source of the only segmentation, as a metadata change does. */
  const reloadSource = (page: Page) =>
    page.evaluate(() => {
      const { displaySetService, segmentationService } = (window as any).services;
      const { displaySetId } = segmentationService.getSegmentations()[0].source;
      displaySetService.notifyDisplaySetUpdated(displaySetId, 'reload');
      return displaySetService.getDisplaySetByUID(displaySetId).imageIds as string[];
    });

  test.beforeEach(async ({ page, rightPanelPageObject, viewportPageObject }) => {
    await visitStudyOptions(page, volumeStudy, {
      mode: 'viewer',
      customization: 'segmentation/segmentationEditing',
      delay: 2000,
    });
    await waitForViewportsRendered(page);
    await paintSegment(rightPanelPageObject, viewportPageObject, { openPanel: true });
  });

  test('are measured once more after a reload, which loads all of its images again', async ({
    page,
  }) => {
    const before = await getSegmentStats({ page, segmentIndex: 1 });

    await reloadSource(page);
    expect(
      await readNamedStats(page),
      'Expected the statistics of the old data to go'
    ).toBeUndefined();

    // A pane loads the images near the one it shows; the statistics read all 128.
    const after = await getSegmentStats({ page, segmentIndex: 1, attempts: 60 });
    expect(statNamed(after, 'count').value).toBe(statNamed(before, 'count').value);
    expect(statNamed(after, 'volume').value).toBe(statNamed(before, 'volume').value);
  });

  test('stay cleared, and the wait ends, when an image of the reload does not load', async ({
    page,
  }) => {
    await getSegmentStats({ page, segmentIndex: 1 });
    // An image far from the one on display fails from now on.
    const failing = await page.evaluate(() => {
      const { displaySetService, segmentationService } = (window as any).services;
      const { displaySetId } = segmentationService.getSegmentations()[0].source;
      const { imageIds } = displaySetService.getDisplaySetByUID(displaySetId);
      return /\/instances\/([^/]+)\//.exec(imageIds[imageIds.length - 3])[1];
    });
    await page.route(`**/instances/${failing}/**`, route => route.abort());
    const givenUp = page.waitForEvent('console', {
      predicate: message => message.text().includes('are not computed'),
      timeout: 60_000,
    });

    await reloadSource(page);
    await givenUp;

    // No old numbers, and no numbers of the images that did load.
    expect(await readNamedStats(page)).toBeUndefined();
  });
});

test('refuses a calibration line on a view drawn from a volume, and calibrates nothing', async ({
  page,
  DOMOverlayPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await visitStudy(page, volumeStudy, 'viewer', 2000);
  await waitForViewportsRendered(page);
  const activeViewport = await viewportPageObject.active;
  const calibrationItem = page.getByRole('menuitem').and(page.getByTestId('CalibrationLine'));
  const reference = () =>
    page.evaluate(() => {
      const { viewportGridService: grid, cornerstoneViewportService: viewports } = (window as any)
        .services;
      const current = viewports.getCornerstoneViewport(grid.getActiveViewportId());
      const ref = current?.getViewReference();
      return { image: !!ref?.referencedImageId, volume: !!ref?.volumeId };
    });
  await expect.poll(reference).toEqual({ image: true, volume: false });
  await mainToolbarPageObject.moreTools.click();
  await expect(calibrationItem).toBeEnabled();
  await page.keyboard.press('Escape');

  // A coronal plane of the sagittal MR is cut from its volume: it shows no acquired image. The
  // planes of the orientation menu have no page object yet.
  await activeViewport.pane.hover();
  await activeViewport.overlayMenu.orientation.click();
  await page.getByTestId('orientationMenu-coronal').click();
  await waitForViewportsRendered(page);
  const notifications = await recordNotifications(page);
  /** The calibration of each image of the series, as the measurements read it. */
  const calibrations = () =>
    page.evaluate(() => {
      const { cornerstone, services } = window as any;
      const [displaySetId] = services.viewportGridService.getDisplaySetsUIDsForViewport(
        services.viewportGridService.getActiveViewportId()
      );
      return services.displaySetService
        .getDisplaySetByUID(displaySetId)
        .imageIds.map(imageId =>
          JSON.stringify(cornerstone.metaData.get('calibratedPixelSpacing', imageId) ?? null)
        ) as string[];
    });
  const calibrationsBefore = await calibrations();

  await mainToolbarPageObject.moreTools.click();
  await expect.poll(reference).toEqual({ image: false, volume: true });
  await expect(calibrationItem).toBeDisabled();
  await page.keyboard.press('Escape');

  // A shortcut or an already active tool can still start a line after the view changes.
  await page.evaluate(() => {
    (window as any).commandsManager.runCommand('setToolActive', { toolName: 'CalibrationLine' });
  });
  await activeViewport.normalizedDragAt(calibrationLine);

  await expect.poll(notifications).toEqual([
    expect.objectContaining({
      type: 'warning',
      message: expect.stringContaining('from a volume'),
    }),
  ]);
  // No length is asked for, the line goes, and no image of the series is calibrated.
  await expect(DOMOverlayPageObject.dialog.input.locator).toBeHidden();
  await expect(activeViewport.annotationTextBoxes).toHaveCount(0);
  expect(await calibrations()).toEqual(calibrationsBefore);

  // The acquisition plane now references a sagittal image but is still drawn
  // from the volume. Calibrating one image cannot rescale that grid.
  await activeViewport.pane.hover();
  await activeViewport.overlayMenu.orientation.click();
  await page.getByTestId('orientationMenu-acquisition').click();
  await waitForViewportsRendered(page);
  await mainToolbarPageObject.moreTools.click();
  await expect.poll(reference).toEqual({ image: true, volume: true });
  await expect(calibrationItem).toBeDisabled();
  await page.keyboard.press('Escape');

  // Reopen the very same series as direct images in a fresh pane.
  await page.evaluate(() => {
    const { viewportGridService: grid } = (window as any).services;
    const [source] = grid.getDisplaySetsUIDsForViewport(grid.getActiveViewportId());
    const viewportId = 'fresh';
    grid.setLayout({
      numRows: 1,
      numCols: 1,
      activeViewportId: viewportId,
      findOrCreateViewport: () => ({
        viewportId,
        viewportOptions: { viewportId },
        assignment: { viewportId, source },
      }),
    });
  });
  await expect.poll(reference).toEqual({ image: true, volume: false });
  await mainToolbarPageObject.moreTools.click();
  await expect(calibrationItem).toBeEnabled();
});

test('measures the bidirectional of a segment again in place after an edit on another slice', async ({
  page,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  await visitStudy(page, volumeStudy, 'segmentation', 2000);
  await waitForViewportsRendered(page);
  await paintSegment(rightPanelPageObject, viewportPageObject);
  const activeViewport = await viewportPageObject.active;
  const { stats } = rightPanelPageObject.labelMapSegmentationPanel.panel.nthSegment(0);
  await getSegmentStats({ page, segmentIndex: 1 });
  await stats.bidirectional.compute();
  await expect(stats.bidirectional.length).toHaveText(/^L: [\d.]+ mm$/);
  const lengthText = await stats.bidirectional.length.textContent();
  await stats.close();

  // A smaller stroke ten slices away: the largest bidirectional stays where it was drawn.
  const shownSlice = activeViewport.overlayText.bottomRight.instanceNumber;
  const drawnOn = await shownSlice.textContent();
  await activeViewport.sliceNavigation.scrollBy(10);
  await expect(shownSlice).not.toHaveText(drawnOn);
  const editedOn = await shownSlice.textContent();
  const searched = waitForBidirectionalSearch(page);
  await activeViewport.normalizedDragAt(smallBrushStroke);
  // The statistics measure it again after the edit.
  await searched;

  // The card keeps the annotation's measurement, and once it shows, the pane is still on the
  // slice of the edit: the measurement did not take it back to the slice of the bidirectional.
  await stats.open();
  await expect(stats.bidirectional.length).toHaveText(lengthText);
  await expect(shownSlice).toHaveText(editedOn);
});

test('keeps the statistics of a volume when one of its slices is calibrated', async ({
  page,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  await visitStudy(page, volumeStudy, 'segmentation', 2000);
  await waitForViewportsRendered(page);
  await paintSegment(rightPanelPageObject, viewportPageObject);

  const before = await getSegmentStats({ page, segmentIndex: 1 });
  expect(statNamed(before, 'volume')).toMatchObject({ label: 'Volume', unit: 'mm³' });
  expect(statNamed(before, 'area')).toBeUndefined();

  // The segmentation mode has no Calibration line: calibrate the shown slice as it does.
  const scale = await page.evaluate(() => {
    const win = window as any;
    const { viewportGridService, cornerstoneViewportService, segmentationService } = win.services;
    win.__statsBeforeCalibration =
      segmentationService.getSegmentations()[0].segments[1].cachedStats;
    const viewport = cornerstoneViewportService.getCornerstoneViewport(
      viewportGridService.getActiveViewportId()
    );
    const imageId = viewport.getCurrentImageId();
    win.cornerstoneTools.utilities.calibrateImageSpacing(imageId, viewport.getRenderingEngine(), {
      type: 'User',
      scale: 0.5,
    });
    return win.cornerstone.metaData.get('calibratedPixelSpacing', imageId)?.scale;
  });
  expect(scale, 'Expected the slice to be calibrated').toBe(0.5);

  // Longer than the statistics take to start and to compute.
  await page.waitForTimeout(2500);
  const kept = await page.evaluate(() => {
    const win = window as any;
    return (
      win.services.segmentationService.getSegmentations()[0].segments[1].cachedStats ===
      win.__statsBeforeCalibration
    );
  });
  expect(kept, 'Expected the statistics of the volume to stay as they were').toBe(true);
});
