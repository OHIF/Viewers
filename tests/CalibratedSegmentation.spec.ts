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
import { downloadAsString } from './utils/download';
import { recordNotifications } from './utils/recordNotifications';

// Two radiographs whose files state no pixel spacing: images measured one by one, in pixels until
// calibrated.
const radiographStudy = '1.2.276.0.7230010.3.1.2.2155604110.4180.1021041295.21';
// A sagittal head MR of 128 images: a volume, which keeps the spacing of its grid when one of its
// slices is calibrated.
const volumeStudy = '1.3.12.2.1107.5.2.32.35162.30000015050317233592200000046';
// A CT of 174 axial images.
const axialStudy = '1.3.6.1.4.1.25403.345050719074.3824.20170125113417.1';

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

/** Opens the axial CT in three planes. The axial pane is the active one. */
async function openInMPR(page: Page, viewportPageObject: ViewportPageObject) {
  await visitStudyOptions(page, `${axialStudy}&hangingprotocolId=mpr`, {
    mode: 'segmentation',
    waitForNetworkIdle: false,
  });
  // The viewer can still be starting here: first wait until it draws, then count its panes.
  await waitForViewportsRendered(page, { settle: false });
  await expect(viewportPageObject.panes).toHaveCount(3);
  await waitForViewportsRendered(page);
  return viewportPageObject.getById('mpr-axial');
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

    // An image is a plane: an area, in pixels without a pixel spacing, and no volume.
    const before = await getSegmentStats({ page, segmentIndex: 1 });
    const count = statNamed(before, 'count').value as number;
    expect(statNamed(before, 'area')).toMatchObject({ label: 'Area', unit: 'px²', value: count });
    expect(statNamed(before, 'volume'), 'Expected no volume of a plane').toBeUndefined();
    await segment.stats.open();
    await expect(segment.stats.labels.filter({ hasText: /^Area$/ })).toHaveCount(1);
    await expect(segment.stats.labels.filter({ hasText: /^Volume$/ })).toHaveCount(0);
    await expect(segment.stats.unit('Area')).toHaveText('px²');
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
    await expect(label).toHaveText(/^L: [\d.]+ px\s*W: [\d.]+ px$/);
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

    // The calibration says that a pixel is 2 mm. So the annotation measures itself again, a length
    // of 100 px becomes 200 mm User, and the card follows it.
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
      unit: 'px²',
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

  await expect.poll(notifications.read).toEqual([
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
        content: { viewportId, source },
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

test('keeps the bidirectional of a segment on the axial images after an edit in the sagittal pane', async ({
  page,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const axial = await openInMPR(page, viewportPageObject);
  const sagittal = await viewportPageObject.getById('mpr-sagittal');
  const axialSlice = axial.overlayText.bottomRight.instanceNumber;
  /** The long axis: its size in the text beside it, and its length on the screen. */
  const longAxis = async () => {
    await expect(axial.bidirectionalAxes).toHaveCount(2);
    const text = await axial.annotationTextBoxes.locator('tspan').first().textContent();
    return {
      mm: parseFloat(text.replace('L: ', '')),
      pixels: await axial.bidirectionalAxes
        .first()
        .evaluate((axis: SVGLineElement) => axis.getTotalLength()),
    };
  };
  /** The first press in another pane only activates it. */
  const activate = async (viewport: IViewportPageObject) => {
    await viewport.normalizedClickAt([{ x: 0.5, y: 0.3 }]);
    await expect(viewport.pane).toHaveAttribute('data-is-active', 'true');
  };

  await paintSegment(rightPanelPageObject, viewportPageObject);
  await getSegmentStats({ page, segmentIndex: 1 });
  const { stats } = rightPanelPageObject.labelMapSegmentationPanel.panel.nthSegment(0);
  await stats.bidirectional.compute();
  const before = await longAxis();
  await stats.close();
  const measuredOn = await axialSlice.textContent();

  // A longer stroke in the sagittal pane, on another axial image.
  await activate(sagittal);
  const searched = waitForBidirectionalSearch(page);
  await sagittal.normalizedDragAt({ start: { x: 0.45, y: 0.42 }, end: { x: 0.8, y: 0.42 } });
  await searched;

  // The measurement went to that image. No pane follows it unasked, or draws it in another plane.
  await expect(axial.bidirectionalAxes).toHaveCount(0);
  await expect(axialSlice).toHaveText(measuredOn);
  await expect(sagittal.bidirectionalAxes).toHaveCount(0);

  // Its one row takes the axial pane there, from the sagittal pane and from the axial one.
  await page.getByTestId('panelMeasurement-btn').click();
  await expect(page.locator('[data-cy^="measurement-table-row-"]')).toHaveCount(1);
  const row = page.getByTestId('measurement-table-row-0').getByTestId('data-row-title');
  await row.click();
  const after = await longAxis();
  await expect(axialSlice).not.toHaveText(measuredOn);
  expect(after.mm).toBeGreaterThan(before.mm);
  expect(after.pixels / after.mm, 'Expected its full length').toBeCloseTo(
    before.pixels / before.mm,
    1
  );
  await expect(sagittal.bidirectionalAxes).toHaveCount(0);

  await activate(axial);
  await axial.sliceNavigation.toFirstSlice();
  await expect(axial.bidirectionalAxes).toHaveCount(0);
  await row.click();
  expect((await longAxis()).mm).toBe(after.mm);
});

test('exports no old size of a locked bidirectional after an edit of its segment', async ({
  page,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const axial = await openInMPR(page, viewportPageObject);
  const notifications = await recordNotifications(page);
  const files: string[] = [];
  page.on('download', async download => void files.push(await downloadAsString(download)));
  const labelMapPanel = rightPanelPageObject.labelMapSegmentationPanel;
  const { stats } = labelMapPanel.panel.nthSegment(0);
  const measurementTab = page.getByTestId('panelMeasurement-btn');
  const row = page.getByTestId('measurement-table-row-0');
  const csv = page.getByRole('button', { name: 'CSV' });
  const length = async () => Number(/L: ([\d.]+) mm/.exec(await row.innerText())?.[1]);
  const refusals = async () =>
    (await notifications.read()).filter(({ id }) => id === 'measurements-export-outdated').length;
  /** Where the axial pane draws the long axis. */
  const drawnAxis = () =>
    axial.bidirectionalAxes
      .first()
      .evaluate(({ x1, y1, x2, y2 }: SVGLineElement) =>
        [x1, y1, x2, y2].map(({ baseVal }) => baseVal.value)
      );
  const toggleLock = async () => {
    await row.getByTestId('actionsMenuTrigger').click();
    await page.getByTestId('LockToggle').click();
  };

  await paintSegment(rightPanelPageObject, viewportPageObject);
  await getSegmentStats({ page, segmentIndex: 1 });
  await stats.bidirectional.compute();
  await measurementTab.click();
  await expect.poll(length).toBeGreaterThan(0);
  const measured = await length();
  const axis = await drawnAxis();
  // The text at that line in the axial pane.
  const [{ annotationUID }] = await getAnnotationStats(page, { toolName: 'SegmentBidirectional' });
  const label = axial.getSvgAnnotationStatTextLines(annotationUID);
  const note = label.filter({ hasText: 'Segment changed' });
  const labelText = async () => (await label.allTextContents()).filter(Boolean);
  const labelLength = async () => Number(/^L: ([\d.]+) mm$/.exec((await labelText())[0])?.[1]);
  await expect.poll(labelLength).toBeCloseTo(measured, 0);
  const numbers = await labelText();
  expect(numbers).toHaveLength(2);
  await toggleLock();

  // The segment grows. At once the locked measurement is not its size any more.
  const compared = waitForBidirectionalSearch(page);
  await axial.normalizedDragAt({ start: { x: 0.3, y: 0.45 }, end: { x: 0.7, y: 0.45 } });
  await expect(row).toContainText('Segment changed');
  await expect(row).not.toContainText(/\d mm/);
  await csv.click();
  await expect.poll(refusals).toBe(1);

  // The automatic measurement compares it, and leaves its axes. Before that, the lock has to stay.
  await compared;
  await expect(row).toContainText('Segment changed');
  expect(await drawnAxis()).toEqual(axis);
  // Its text still has the size of the line, and says the same.
  await expect(note).toHaveCount(1);
  expect(await labelText()).toEqual([...numbers, 'Segment changed']);

  // Without its lock it is still the old one, until a reader measures again.
  await toggleLock();
  await expect(row).toContainText('Segment changed');
  await expect(note).toHaveCount(1);
  await labelMapPanel.menuButton.click();
  await stats.bidirectional.compute();
  await measurementTab.click();
  await expect.poll(length).toBeGreaterThan(measured * 1.2);
  await expect.poll(labelLength).toBeCloseTo(await length(), 0);
  await expect(note).toHaveCount(0);
  await csv.click();
  await expect.poll(() => files.length, 'Only the last click gave a file').toBe(1);
  const [header, values] = files[0].split('\n').map(cells => cells.split(','));
  expect(Number(values[header.indexOf('Length')])).toBeCloseTo(await length(), 0);
  expect(await refusals()).toBe(1);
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
