import type { Page } from '@playwright/test';

import {
  compareViewportCanvasStats,
  expect,
  getSettledViewportCanvasStats,
  test,
  visitStudy,
  waitForRenderCycleForAction,
  waitForViewportNotBlank,
  withKeyHeld,
} from './utils';
import {
  expectViewportChanged,
  expectViewportNotBlack,
  expectViewportUnchanged,
} from './utils/assertions';

// 79 slices. An odd count has one center slice, so MPR opens on the slice an orientation
// change comes back to.
const SERIES = 'Recon 2: LIVER 3 PHASE (AP)';

const AXIAL = 'mpr-axial';
const SAGITTAL = 'mpr-sagittal';
const CORONAL = 'mpr-coronal';

// The top and left orientation markers of each MPR pane.
const MARKERS = {
  axial: { top: 'A', left: 'R' },
  sagittal: { top: 'H', left: 'A' },
  coronal: { top: 'H', left: 'R' },
};

// Smallest share of grid cells that differ between two MPR planes (26 to 33% measured).
const MIN_PLANE_DIFFERENCE = 0.05;

async function switchLayout(page: Page, selectLayout: () => Promise<void>) {
  await waitForRenderCycleForAction(page, selectLayout, {
    needsRenderTimeout: 20000,
    renderedTimeout: 60000,
  });
}

// The first image of a series can take long to arrive while other tests load volumes.
const SERIES_LOAD = { timeout: 30_000 };

test.beforeEach(async ({ page, leftPanelPageObject, viewportPageObject }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785';
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 2000);

  // Load a fixed series, so the tests do not depend on which series opens first.
  await leftPanelPageObject.loadSeriesByDescription(SERIES);
  const { overlayText } = await viewportPageObject.active;
  await expect(overlayText.bottomRight.instanceNumber).toContainText('(1/79)', SERIES_LOAD);
  await waitForViewportNotBlank({ page, ...SERIES_LOAD });
});

test('shows a different plane in each MPR pane', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', error => pageErrors.push(error));

  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.MPR.click());
  await expect(viewportPageObject.panes).toHaveCount(3);

  const panes = [
    { viewportId: AXIAL, markers: MARKERS.axial },
    { viewportId: SAGITTAL, markers: MARKERS.sagittal },
    { viewportId: CORONAL, markers: MARKERS.coronal },
  ];
  for (const { viewportId, markers } of panes) {
    const { orientationMarkers } = await viewportPageObject.getById(viewportId);
    await expect(orientationMarkers.topMid).toHaveText(markers.top);
    await expect(orientationMarkers.leftMid).toHaveText(markers.left);
    await expectViewportNotBlack({ page, viewportId });
  }

  const axial = await getSettledViewportCanvasStats({ page, viewportId: AXIAL });
  const sagittal = await getSettledViewportCanvasStats({ page, viewportId: SAGITTAL });
  const coronal = await getSettledViewportCanvasStats({ page, viewportId: CORONAL });
  const difference = (before, after) =>
    compareViewportCanvasStats({ before, after }).changedCellRatio;
  expect(difference(axial, sagittal)).toBeGreaterThan(MIN_PLANE_DIFFERENCE);
  expect(difference(axial, coronal)).toBeGreaterThan(MIN_PLANE_DIFFERENCE);
  expect(difference(sagittal, coronal)).toBeGreaterThan(MIN_PLANE_DIFFERENCE);

  expect(pageErrors, 'Expected no uncaught error while opening MPR').toEqual([]);
});

test('redraws an MPR pane in each orientation picked from its menu', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.MPR.click());
  await expect(viewportPageObject.panes).toHaveCount(3);

  const axialPane = await viewportPageObject.getById(AXIAL);
  const { orientationMarkers } = axialPane;
  const initialAxial = await getSettledViewportCanvasStats({ page, viewportId: AXIAL });
  const initialSagittal = await getSettledViewportCanvasStats({ page, viewportId: SAGITTAL });
  const initialCoronal = await getSettledViewportCanvasStats({ page, viewportId: CORONAL });

  let previous = initialAxial;
  for (const orientation of ['sagittal', 'coronal', 'axial'] as const) {
    await axialPane.overlayMenu.orientation.select(orientation);

    await expect(orientationMarkers.topMid).toHaveText(MARKERS[orientation].top);
    await expect(orientationMarkers.leftMid).toHaveText(MARKERS[orientation].left);
    await expectViewportChanged({ page, viewportId: AXIAL, before: previous });
    await expectViewportNotBlack({ page, viewportId: AXIAL });
    previous = await getSettledViewportCanvasStats({ page, viewportId: AXIAL });

    await expectViewportUnchanged({ page, viewportId: SAGITTAL, before: initialSagittal });
    await expectViewportUnchanged({ page, viewportId: CORONAL, before: initialCoronal });
  }

  // Back on Axial, the pane shows the image it opened with.
  await expectViewportUnchanged({ page, viewportId: AXIAL, before: initialAxial });
});

test('moves the other two panes when the crosshairs jump to a point', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.MPR.click());
  await expect(viewportPageObject.panes).toHaveCount(3);

  const axialPane = await viewportPageObject.getById(AXIAL);
  const sagittalSlice = (await viewportPageObject.getById(SAGITTAL)).overlayText.bottomRight
    .instanceNumber;
  const coronalSlice = (await viewportPageObject.getById(CORONAL)).overlayText.bottomRight
    .instanceNumber;
  const axialSlice = axialPane.overlayText.bottomRight.instanceNumber;
  await expect(axialSlice).toContainText('(40/79)');
  await expect(sagittalSlice).toHaveText('257/512');
  await expect(coronalSlice).toHaveText('257/512');

  await mainToolbarPageObject.crosshairs.click();
  const axialCrosshairLines = viewportPageObject.crosshairs.axial.locator.locator('line');
  await expect(axialCrosshairLines).toHaveCount(4);
  const verticalLineX = await axialCrosshairLines.first().getAttribute('x1');
  const initialAxial = await getSettledViewportCanvasStats({ page, viewportId: AXIAL });
  const initialSagittal = await getSettledViewportCanvasStats({ page, viewportId: SAGITTAL });
  const initialCoronal = await getSettledViewportCanvasStats({ page, viewportId: CORONAL });

  // Shift + click moves the crosshair center to the clicked point.
  await withKeyHeld({
    page,
    key: 'Shift',
    action: () => axialPane.normalizedClickAt([{ x: 0.3, y: 0.4 }]),
  });

  await expect(axialCrosshairLines.first()).not.toHaveAttribute('x1', verticalLineX);
  await expect(sagittalSlice).not.toHaveText('257/512');
  await expect(coronalSlice).not.toHaveText('257/512');
  await expectViewportChanged({ page, viewportId: SAGITTAL, before: initialSagittal });
  await expectViewportChanged({ page, viewportId: CORONAL, before: initialCoronal });
  await expectViewportNotBlack({ page, viewportId: SAGITTAL });
  await expectViewportNotBlack({ page, viewportId: CORONAL });

  // The clicked pane stays on its slice.
  await expect(axialSlice).toContainText('(40/79)');
  await expectViewportUnchanged({ page, viewportId: AXIAL, before: initialAxial });
});

test('shows the same stack image again after leaving MPR', async ({
  page,
  leftPanelPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const stackImage = await getSettledViewportCanvasStats({ page });

  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.MPR.click());
  await expect(viewportPageObject.panes).toHaveCount(3);

  // The 1x1 grid keeps MPR's axial pane, still on the reconstructed center slice.
  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.grid(1, 1).click());
  await expect(viewportPageObject.panes).toHaveCount(1);
  const { overlayText } = await viewportPageObject.getById(AXIAL);
  await expect(overlayText.bottomRight.instanceNumber).toContainText('(40/79)');

  // Loading the series again turns that pane back into a stack on its first image.
  await leftPanelPageObject.loadSeriesByDescription(SERIES);
  await expect(overlayText.bottomRight.instanceNumber).toContainText('(1/79)');
  await expectViewportUnchanged({ page, viewportId: AXIAL, before: stackImage });
});
