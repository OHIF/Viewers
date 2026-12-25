import {
  checkForGridScreenshot,
  checkForViewportScreenshot,
  expect,
  expectAnnotationStatsText,
  measurementTextFormatters,
  screenShotPaths,
  test,
  visitRenderedStudy,
  waitForPaintToSettle,
  waitForRenderCycleForAction,
  waitForViewportsRendered,
} from './utils';
import { getPaneFindings, getPaneIds } from './utils/findings';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.25403.345050719074.3824.20170125095438.5';
  await visitRenderedStudy(page, studyInstanceUID);
});

test('jumps to a tracked bidirectional measurement in MPR', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  await rightPanelPageObject.toggle();
  await rightPanelPageObject.measurementsPanel.select();

  const [viewportId] = await getPaneIds(page);
  const shownSeries = async () => (await getPaneFindings(page, viewportId))?.sourceDisplaySetUID;
  const firstSeries = await shownSeries();
  expect(firstSeries).toBeTruthy();
  await waitForRenderCycleForAction(
    page,
    () => leftPanelPageObject.loadSeriesByDescription('Body 4.0 CE', 1),
    { needsRenderTimeout: 20_000 }
  );
  await expect.poll(shownSeries).not.toBe(firstSeries);
  await waitForViewportsRendered(page);

  await (await viewportPageObject.active).sliceNavigation.toSlice(20);

  await mainToolbarPageObject.measurementTools.bidirectional.click();
  const activeViewport = await viewportPageObject.active;
  await activeViewport.clickAt([
    { x: 405, y: 277 },
    { x: 515, y: 339 },
  ]);

  await DOMOverlayPageObject.viewport.measurementTracking.confirm.click();

  // The jumps below target this single tracked bidirectional; pin its panel
  // entry, SVG text, and cachedStats so a failed draw is caught here rather
  // than as a pixel diff.
  await expect(rightPanelPageObject.measurementsPanel.panel.rows).toHaveCount(1);

  const expectedLength = '76.3';
  const expectedWidth = '50.8';

  await expectAnnotationStatsText({
    page,
    activeViewport,
    rightPanelPageObject,
    toolName: 'Bidirectional',
    expectedPanelPrimaryLines: [
      measurementTextFormatters.bidirectionalLengthLine(expectedLength),
      measurementTextFormatters.bidirectionalWidthLine(expectedWidth),
    ],
    expectedSvgLines: [
      measurementTextFormatters.bidirectionalLengthLine(expectedLength),
      measurementTextFormatters.bidirectionalWidthLine(expectedWidth),
    ],
    assertStats: stats => {
      expect(stats.unit).toBe('mm');
      expect((stats.length as number).toFixed(1)).toBe(expectedLength);
      expect((stats.width as number).toFixed(1)).toBe(expectedWidth);
    },
  });

  // scroll away
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.jumpToMeasurementMPR.initialDraw,
  });

  // Focus on the canvas first, then use mouse wheel to scroll away
  await (await viewportPageObject.active).sliceNavigation.toSlice(0);

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.jumpToMeasurementMPR.scrollAway,
  });

  await rightPanelPageObject.measurementsPanel.panel.nthMeasurement(0).click();

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.jumpToMeasurementMPR.jumpToMeasurementStack,
  });

  await mainToolbarPageObject.layoutSelection.MPR.click();
  await expect(viewportPageObject.panes).toHaveCount(3);
  await waitForViewportsRendered(page, { timeout: 30_000 });

  // jump in viewport again
  await rightPanelPageObject.measurementsPanel.panel.nthMeasurement(0).click();
  await waitForViewportsRendered(page);

  await checkForGridScreenshot({
    page,
    viewportPageObject,
    screenshotPath: screenShotPaths.jumpToMeasurementMPR.jumpInMPR,
  });

  const sourcesInMPR = async () => {
    const panes = await Promise.all((await getPaneIds(page)).map(id => getPaneFindings(page, id)));
    return [...new Set(panes.map(pane => pane?.sourceDisplaySetUID))];
  };
  const [measuredSeries] = await sourcesInMPR();
  await waitForRenderCycleForAction(
    page,
    () => leftPanelPageObject.loadSeriesByDescription('Lung 3.0 CE'),
    { renderedTimeout: 30_000 }
  );
  // Every pane draws the new series, and its volume has loaded.
  await expect.poll(async () => (await sourcesInMPR()).includes(measuredSeries)).toBe(false);
  await waitForViewportsRendered(page, { timeout: 30_000 });
  await waitForPaintToSettle(page);

  await checkForGridScreenshot({
    page,
    viewportPageObject,
    screenshotPath: screenShotPaths.jumpToMeasurementMPR.changeSeriesInMPR,
  });

  await rightPanelPageObject.measurementsPanel.panel.nthMeasurement(0).click();

  await checkForGridScreenshot({
    page,
    viewportPageObject,
    screenshotPath: screenShotPaths.jumpToMeasurementMPR.jumpToMeasurementAfterSeriesChange,
  });
});
