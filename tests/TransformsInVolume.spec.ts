import {
  expect,
  getSettledViewportCanvasStats,
  mirrorViewportCanvasStats,
  test,
  visitStudy,
  waitForRenderCycleForAction,
  waitForViewportNotBlank,
} from './utils';
import {
  expectViewportChanged,
  expectViewportNotBlack,
  expectViewportUnchanged,
} from './utils/assertions';

// 79 slices. An odd count has one center slice, so Reset View returns to the slice MPR opens on.
const SERIES = 'Recon 2: LIVER 3 PHASE (AP)';

const AXIAL = 'mpr-axial';
const SAGITTAL = 'mpr-sagittal';
const CORONAL = 'mpr-coronal';

// The first image of a series can take long to arrive while other tests load volumes.
const SERIES_LOAD = { timeout: 30_000 };

test.beforeEach(
  async ({ page, leftPanelPageObject, mainToolbarPageObject, viewportPageObject }) => {
    const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785';
    const mode = 'viewer';
    await visitStudy(page, studyInstanceUID, mode, 2000);

    // Load a fixed series, so the tests do not depend on which series opens first.
    await leftPanelPageObject.loadSeriesByDescription(SERIES);
    const { overlayText } = await viewportPageObject.active;
    await expect(overlayText.bottomRight.instanceNumber).toContainText('(1/79)', SERIES_LOAD);
    await waitForViewportNotBlank({ page, ...SERIES_LOAD });

    // The axial pane is the active one when MPR opens, so the toolbar actions apply to it.
    await waitForRenderCycleForAction(
      page,
      () => mainToolbarPageObject.layoutSelection.MPR.click(),
      {
        needsRenderTimeout: 20000,
        renderedTimeout: 60000,
      }
    );
    await expect(viewportPageObject.panes).toHaveCount(3);
    const { orientationMarkers } = await viewportPageObject.getById(AXIAL);
    await expect(orientationMarkers.topMid).toHaveText('A');
    await expect(orientationMarkers.leftMid).toHaveText('R');
  }
);

test('flips and rotates the active MPR pane and leaves the other two alone', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const { orientationMarkers } = await viewportPageObject.getById(AXIAL);
  const initialAxial = await getSettledViewportCanvasStats({ page, viewportId: AXIAL });
  const initialSagittal = await getSettledViewportCanvasStats({ page, viewportId: SAGITTAL });
  const initialCoronal = await getSettledViewportCanvasStats({ page, viewportId: CORONAL });

  await mainToolbarPageObject.moreTools.flipHorizontal.click();

  await expect(orientationMarkers.topMid).toHaveText('A');
  await expect(orientationMarkers.leftMid).toHaveText('L');
  await expectViewportChanged({ page, viewportId: AXIAL, before: initialAxial });
  // The flipped image is the first one mirrored left to right. The pane is an odd number of
  // pixels wide, so the mirrored cells are off by a pixel and need a wider tolerance.
  await expectViewportUnchanged({
    page,
    viewportId: AXIAL,
    before: mirrorViewportCanvasStats(initialAxial),
    cellTolerance: 16,
  });
  const flippedAxial = await getSettledViewportCanvasStats({ page, viewportId: AXIAL });

  await mainToolbarPageObject.moreTools.rotateRight.click();

  // A quarter turn clockwise moves each marker one edge around.
  await expect(orientationMarkers.topMid).toHaveText('L');
  await expect(orientationMarkers.leftMid).toHaveText('P');
  await expectViewportChanged({ page, viewportId: AXIAL, before: flippedAxial });
  await expectViewportNotBlack({ page, viewportId: AXIAL });

  await expectViewportUnchanged({ page, viewportId: SAGITTAL, before: initialSagittal });
  await expectViewportUnchanged({ page, viewportId: CORONAL, before: initialCoronal });
});

test('Reset View restores a flipped, rotated, inverted and zoomed MPR pane', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const axialPane = await viewportPageObject.getById(AXIAL);
  const { orientationMarkers } = axialPane;
  const initialAxial = await getSettledViewportCanvasStats({ page, viewportId: AXIAL });
  const initialSagittal = await getSettledViewportCanvasStats({ page, viewportId: SAGITTAL });
  const initialCoronal = await getSettledViewportCanvasStats({ page, viewportId: CORONAL });

  await mainToolbarPageObject.moreTools.flipHorizontal.click();
  await mainToolbarPageObject.moreTools.rotateRight.click();
  await expect(orientationMarkers.topMid).toHaveText('L');
  await expect(orientationMarkers.leftMid).toHaveText('P');
  const rotatedAxial = await getSettledViewportCanvasStats({ page, viewportId: AXIAL });

  // Invert follows the window level link between the MPR panes, so all three invert.
  await mainToolbarPageObject.moreTools.invert.click();
  await expectViewportChanged({ page, viewportId: AXIAL, before: rotatedAxial });
  await expectViewportChanged({ page, viewportId: SAGITTAL, before: initialSagittal });
  await expectViewportChanged({ page, viewportId: CORONAL, before: initialCoronal });
  const invertedAxial = await getSettledViewportCanvasStats({ page, viewportId: AXIAL });

  // A downward drag with the Zoom tool zooms in.
  await mainToolbarPageObject.zoomTool.click();
  await axialPane.normalizedDragAt({ start: { x: 0.5, y: 0.4 }, end: { x: 0.5, y: 0.55 } });
  await expectViewportChanged({ page, viewportId: AXIAL, before: invertedAxial });

  await mainToolbarPageObject.moreTools.reset.click();

  await expect(orientationMarkers.topMid).toHaveText('A');
  await expect(orientationMarkers.leftMid).toHaveText('R');
  await expectViewportUnchanged({ page, viewportId: AXIAL, before: initialAxial });
  await expectViewportUnchanged({ page, viewportId: SAGITTAL, before: initialSagittal });
  await expectViewportUnchanged({ page, viewportId: CORONAL, before: initialCoronal });
});
