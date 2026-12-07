import {
  checkForViewportScreenshot,
  expect,
  getSettledViewportCanvasStats,
  screenShotPaths,
  test,
  visitStudyAndHydrate,
  waitForViewportsRendered,
} from './utils';
import {
  expectViewportChanged,
  expectViewportNotBlack,
  expectViewportUnchanged,
} from './utils/assertions';

const STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';

// The top and left orientation markers of each orientation.
const MARKERS = {
  axial: { top: 'A', left: 'R' },
  sagittal: { top: 'H', left: 'A' },
  coronal: { top: 'H', left: 'R' },
};

test.beforeEach(async ({ page, leftPanelPageObject, DOMOverlayPageObject, viewportPageObject }) => {
  await visitStudyAndHydrate({
    page,
    leftPanelPageObject,
    DOMOverlayPageObject,
    studyInstanceUID: STUDY_UID,
    modality: 'SEG',
    mode: 'viewer',
  });
  await expect(DOMOverlayPageObject.viewport.segmentationHydration.locator).toBeHidden();
  await waitForViewportsRendered(page);

  // An orientation change opens the volume on its center slice, so start the stack there.
  const viewport = await viewportPageObject.active;
  await viewport.sliceNavigation.toSlice(25);
});

test('keeps the segmentation and a measurement through an orientation change and back', async ({
  page,
  DOMOverlayPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const viewport = await viewportPageObject.active;
  const { orientationMarkers } = viewport;
  const measurementLine = viewport.svg('line').first();

  await mainToolbarPageObject.measurementTools.length.click();
  await viewport.normalizedClickAt([
    { x: 0.42, y: 0.38 },
    { x: 0.58, y: 0.46 },
  ]);
  await DOMOverlayPageObject.viewport.measurementTracking.confirm.click();
  await expect(viewport.annotationTextBoxes).toHaveCount(1);
  const measurementText = await viewport.annotationTextBoxes.textContent();
  // The line's ends in whole pixels: they come back a fraction of a pixel off.
  const readLineEnds = async () => {
    const pixel = async (name: string) =>
      Math.round(Number(await measurementLine.getAttribute(name)));
    return {
      x1: await pixel('x1'),
      y1: await pixel('y1'),
      x2: await pixel('x2'),
      y2: await pixel('y2'),
    };
  };
  const lineEnds = await readLineEnds();
  const axialImage = await getSettledViewportCanvasStats({ page });

  await viewport.overlayMenu.orientation.select('sagittal');

  await expect(orientationMarkers.topMid).toHaveText(MARKERS.sagittal.top);
  await expect(orientationMarkers.leftMid).toHaveText(MARKERS.sagittal.left);
  // The measurement lies on an axial slice, so the sagittal view does not draw it.
  await expect(viewport.annotationTextBoxes).toHaveCount(0);
  await expectViewportChanged({ page, before: axialImage });
  await waitForViewportsRendered(page);
  // The segmentation covers about 7% of the sagittal image, above the 2% a screenshot allows.
  await checkForViewportScreenshot({
    page,
    viewport,
    screenshotPath: screenShotPaths.orientationSwitchState.sagittalWithSegmentation,
  });

  await viewport.overlayMenu.orientation.select('axial');

  await expect(orientationMarkers.topMid).toHaveText(MARKERS.axial.top);
  await expect(orientationMarkers.leftMid).toHaveText(MARKERS.axial.left);
  await expect(viewport.annotationTextBoxes).toHaveText(measurementText);
  await expect.poll(readLineEnds).toEqual(lineEnds);
  // The image and the segmentation drawn on it are the ones shown before the change. The
  // segmentation covers about 4% of the grid cells, and the check allows 1% to differ.
  await expectViewportUnchanged({ page, before: axialImage });
});

test('Reset View keeps the picked orientation and undoes zoom and pan', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const viewport = await viewportPageObject.active;
  const { orientationMarkers } = viewport;
  const axialImage = await getSettledViewportCanvasStats({ page });

  await viewport.overlayMenu.orientation.select('coronal');
  await expect(orientationMarkers.topMid).toHaveText(MARKERS.coronal.top);
  await expect(orientationMarkers.leftMid).toHaveText(MARKERS.coronal.left);
  await expectViewportChanged({ page, before: axialImage });
  await waitForViewportsRendered(page);
  const coronalImage = await getSettledViewportCanvasStats({ page });

  await mainToolbarPageObject.zoomTool.click();
  await viewport.normalizedDragAt({ start: { x: 0.5, y: 0.4 }, end: { x: 0.5, y: 0.6 } });
  await mainToolbarPageObject.panTool.click();
  await viewport.normalizedDragAt({ start: { x: 0.5, y: 0.5 }, end: { x: 0.7, y: 0.6 } });
  await expectViewportChanged({ page, before: coronalImage });

  await mainToolbarPageObject.moreTools.reset.click();

  await expect(orientationMarkers.topMid).toHaveText(MARKERS.coronal.top);
  await expect(orientationMarkers.leftMid).toHaveText(MARKERS.coronal.left);
  await expectViewportUnchanged({ page, before: coronalImage });
  await expectViewportNotBlack({ page });
});
