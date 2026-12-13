import {
  checkForViewportScreenshot,
  expect,
  expectAnnotationStatsText,
  measurementTextFormatters,
  screenShotPaths,
  test,
  visitStudy,
  waitForPaintToSettle,
  waitForViewportRenderCycle,
  waitForViewportsRendered,
} from './utils';

const probeFindingCount = 2;

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.7310.5101.860473186348887719777907797922';
  const mode = 'viewer';

  await visitStudy(page, studyInstanceUID, mode, 5000);

  // Log the actual URL that was loaded
  const currentUrl = page.url();
  console.log(`✅ Actual page URL: ${currentUrl}\n`);
});

test('should hydrate SCOORD3D probe measurements correctly', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  // Navigate to the tracked measurements panel
  await rightPanelPageObject.toggle();
  await rightPanelPageObject.measurementsPanel.select();

  // Double-click on the study browser thumbnail to load the SR
  await leftPanelPageObject.loadSeriesByModality('SR');

  await DOMOverlayPageObject.viewport.segmentationHydration.yes.button.waitFor({
    state: 'visible',
    timeout: 15000,
  });

  const activeViewport = await viewportPageObject.active;

  // Take screenshot before hydration - use viewport locator instead of full page
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.scoord3dProbe.scoord3dProbePreHydration,
  });

  // Zoom in to better see the measurements
  await page.evaluate(() => {
    // Access cornerstone directly from the window object
    const cornerstone = (window as any).cornerstone;
    if (!cornerstone) {
      return;
    }

    const enabledElements = cornerstone.getEnabledElements();
    if (enabledElements.length === 0) {
      return;
    }

    const viewport = enabledElements[0].viewport;
    if (viewport) {
      viewport.setZoom(4);
      viewport.render();
    }
  });
  await waitForViewportsRendered(page);

  // Click the hydrate button to load the SCOORD3D probe measurements
  await DOMOverlayPageObject.viewport.segmentationHydration.yes.click();

  // SR hydration runs through the tracking state machine after the button click.
  // Waiting for "rendered" immediately can resolve on the old viewport before
  // that async work starts, so first wait for the hydrated measurements and
  // target series to be observable, then wait for rendering to complete.
  await expect(rightPanelPageObject.measurementsPanel.panel.rows).not.toHaveCount(0, {
    timeout: 30000,
  });
  await expect(activeViewport.overlayText.topLeft.locator).toContainText('t2_tse_sag', {
    timeout: 30000,
  });
  await waitForViewportsRendered(page, { timeout: 30000 });

  // Take screenshot after hydration showing the probe measurements - use viewport locator
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.scoord3dProbe.scoord3dProbePostHydration,
  });

  // The SR carries exactly two probe findings, each labeled "Lesion" with the
  // finding site as its only detail line and no series/instance line.
  await expect(rightPanelPageObject.measurementsPanel.panel.rows).toHaveCount(probeFindingCount);

  for (let i = 0; i < probeFindingCount; i++) {
    const measurement = rightPanelPageObject.measurementsPanel.panel.nthMeasurement(i);
    await expect(measurement.title).toHaveText('Lesion');
    await expect(measurement.stats.primary.lines).toHaveText(['Peripheral zone of the prostate']);
    await expect(measurement.stats.secondary.lines).toHaveCount(0);
  }

  // Test jumping to a specific measurement by scrolling and clicking
  await page.evaluate(() => {
    // Access cornerstone directly from the window object
    const cornerstone = (window as any).cornerstone;
    if (!cornerstone) {
      return;
    }

    const enabledElements = cornerstone.getEnabledElements();
    if (enabledElements.length === 0) {
      return;
    }

    const viewport = enabledElements[0].viewport;
    if (viewport) {
      viewport.scroll(20);
      viewport.render();
    }
  });
  await waitForViewportsRendered(page, { waitVolumeLoad: false });

  // Click on a data row to jump to the measurement
  const jumpRenderCycle = waitForViewportRenderCycle(page, {
    renderedTimeout: 30000,
    waitVolumeLoad: false,
  });
  await rightPanelPageObject.measurementsPanel.panel.nthMeasurement(0).click();
  await jumpRenderCycle;
  // The nearest acquired slice is index 13. The volume stores the same image at index 5.
  await activeViewport.sliceNavigation.waitForSliceIndex(13);
  await waitForPaintToSettle(page);

  // A hydrated probe computes its stats only once it renders on its slice, so
  // after the jump the first finding reports its voxel coordinate and pixel
  // value (MR has no modality unit).
  const expectedIndex = [151, 173, 5];
  const expectedValue = '291';

  await expectAnnotationStatsText({
    page,
    activeViewport,
    rightPanelPageObject,
    toolName: 'Probe',
    expectedPanelPrimaryLines: [
      measurementTextFormatters.probeValueLine(expectedValue, ''),
      'Peripheral zone of the prostate',
    ],
    expectedSvgLines: [
      measurementTextFormatters.probeIndexSvgLine(expectedIndex),
      measurementTextFormatters.probeValueLine(expectedValue, ''),
    ],
    assertStats: stats => {
      expect(stats.index as number[]).toEqual(expectedIndex);
      expect(stats.value).toBe(Number(expectedValue));
    },
  });

  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.scoord3dProbe.scoord3dProbeJumpToMeasurement,
  });
});

test('should display SCOORD3D probe measurements correctly', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  // First hydrate the SR to load the measurements
  await rightPanelPageObject.toggle();
  await rightPanelPageObject.measurementsPanel.select();
  await leftPanelPageObject.loadSeriesByModality('SR');

  // Wait for the hydrate button to be visible and clickable
  await DOMOverlayPageObject.viewport.segmentationHydration.yes.button.waitFor({
    state: 'visible',
    timeout: 15000,
  });
  await DOMOverlayPageObject.viewport.segmentationHydration.yes.click();

  const activeViewport = await viewportPageObject.active;
  await expect(rightPanelPageObject.measurementsPanel.panel.rows).not.toHaveCount(0, {
    timeout: 30000,
  });
  await expect(activeViewport.overlayText.topLeft.locator).toContainText('t2_tse_sag', {
    timeout: 30000,
  });
  await waitForViewportsRendered(page, { timeout: 30000 });

  // Zoom to show the probe measurements clearly
  await page.evaluate(() => {
    const cornerstone = (window as any).cornerstone;
    if (!cornerstone) {
      return;
    }

    const enabledElements = cornerstone.getEnabledElements();
    if (enabledElements.length === 0) {
      return;
    }

    const viewport = enabledElements[0].viewport;
    if (viewport) {
      viewport.setZoom(3);
      viewport.render();
    }
  });
  await waitForViewportsRendered(page);

  // Take screenshot showing the SCOORD3D probe measurements rendered correctly - use viewport locator
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.scoord3dProbe.scoord3dProbeDisplayedCorrectly,
  });

  // The SR carries exactly two probe findings, each labeled "Lesion" with the
  // finding site as its only detail line and no series/instance line.
  await expect(rightPanelPageObject.measurementsPanel.panel.rows).toHaveCount(probeFindingCount);
  for (let i = 0; i < probeFindingCount; i++) {
    const measurement = rightPanelPageObject.measurementsPanel.panel.nthMeasurement(i);
    await expect(measurement.title).toHaveText('Lesion');
    await expect(measurement.stats.primary.lines).toHaveText(['Peripheral zone of the prostate']);
    await expect(measurement.stats.secondary.lines).toHaveCount(0);
  }
});

test('shows the same voxel coordinates and value for each image-free point after a row jump', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  await rightPanelPageObject.toggle();
  await rightPanelPageObject.measurementsPanel.select();
  await leftPanelPageObject.loadSeriesByModality('SR');
  await DOMOverlayPageObject.viewport.segmentationHydration.yes.click();
  const activeViewport = await viewportPageObject.active;
  const panel = rightPanelPageObject.measurementsPanel.panel;
  await expect(panel.rows).toHaveCount(2);
  await expect(activeViewport.overlayText.topLeft.locator).toContainText('t2_tse_sag');
  await waitForViewportsRendered(page);

  const indices = [
    [151, 173, 5],
    [166, 197, 7],
  ];
  for (const [measurementIndex, index] of indices.entries()) {
    const cycle = waitForViewportRenderCycle(page, { waitVolumeLoad: false });
    await panel.nthMeasurement(measurementIndex).click();
    await cycle;
    const valueLine = measurementTextFormatters.probeValueLine('291', '');
    await expect(activeViewport.svg('circle')).toHaveCount(1);
    await expectAnnotationStatsText({
      page,
      activeViewport,
      rightPanelPageObject,
      measurementIndex,
      toolName: 'Probe',
      expectedPanelPrimaryLines: [valueLine, 'Peripheral zone of the prostate'],
      expectedSvgLines: [measurementTextFormatters.probeIndexSvgLine(index), valueLine],
      assertStats: stats => {
        expect(stats.index).toEqual(index);
        expect(stats.value).toBe(291);
      },
    });
  }
});
