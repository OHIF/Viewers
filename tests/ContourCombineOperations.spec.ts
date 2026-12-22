import {
  test,
  expect,
  waitForViewportRenderCycle,
  checkForViewportScreenshot,
  screenShotPaths,
} from './utils';
import {
  editRTStructureSetCopy,
  getStoredContours,
  openRTStructureSet,
} from './utils/contourStructureSet';

const segments = {
  bigSphere: 'Big Sphere',
  smallSphere: 'Small Sphere',
  result: 'Segment 5',
} as const;

let originalId: string;
let originalContours: Awaited<ReturnType<typeof getStoredContours>>;

// Combining segments edits the RTSTRUCT, so each test edits a copy of it.
test.beforeEach(
  async ({ page, leftPanelPageObject, DOMOverlayPageObject, rightPanelPageObject }) => {
    await openRTStructureSet({
      page,
      leftPanelPageObject,
      DOMOverlayPageObject,
      rightPanelPageObject,
    });
    ({ originalId } = await editRTStructureSetCopy({
      page,
      DOMOverlayPageObject,
      rightPanelPageObject,
    }));
    originalContours = await getStoredContours(page, originalId);
  }
);

// The combined segment is added to the copy; the RTSTRUCT that was opened keeps its four.
test.afterEach(async ({ page }) => {
  expect(
    await getStoredContours(page, originalId),
    'Expected the original RTSTRUCT to be unchanged'
  ).toEqual(originalContours);
});

test.describe('Intersect operation', () => {
  test('intersect Big Sphere with Small Sphere (nested, no edge crossing) produces Small Sphere', async ({
    page,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const contourSegmentationPanel = rightPanelPageObject.contourSegmentationPanel;

    const activeViewport = await viewportPageObject.active;
    await activeViewport.pane.dblclick();

    await contourSegmentationPanel.config.open();

    await contourSegmentationPanel.config.display.fillAndOutline.click();

    await contourSegmentationPanel.panel.segmentByText(segments.bigSphere).click();

    await expect(contourSegmentationPanel.panel.rows, '4 initial segments').toHaveCount(4);

    const combineContours = rightPanelPageObject.contourSegmentationPanel.combineContours;

    await combineContours.open();
    await combineContours.selectOperation('intersect');
    await combineContours.selectSegmentA(segments.bigSphere);
    await combineContours.selectSegmentB(segments.smallSphere);
    await combineContours.enableCreateNewSegment();
    let viewportRenderCycle = waitForViewportRenderCycle(page);
    await combineContours.apply();
    await viewportRenderCycle;

    await expect(contourSegmentationPanel.panel.rows).toHaveCount(5);
    await expect(contourSegmentationPanel.panel.nthSegment(4).title).toHaveText(segments.result);

    await contourSegmentationPanel.segmentsVisibilityToggle.click();

    viewportRenderCycle = waitForViewportRenderCycle(page);
    await contourSegmentationPanel.panel.segmentByText(segments.result).toggleVisibility();
    await viewportRenderCycle;

    await checkForViewportScreenshot({
      page,
      viewport: activeViewport,
      screenshotPath: screenShotPaths.contourCombineOperations.intersectBigSphereSmallSphereResult,
    });
  });
});

test.describe('Subtract operation', () => {
  test('subtract Big Sphere minus Small Sphere (nested, no edge crossing) produces Big Sphere with a hole', async ({
    page,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const contourSegmentationPanel = rightPanelPageObject.contourSegmentationPanel;

    const activeViewport = await viewportPageObject.active;
    await activeViewport.pane.dblclick();

    await contourSegmentationPanel.config.open();

    await contourSegmentationPanel.config.display.fillAndOutline.click();

    await contourSegmentationPanel.panel.segmentByText(segments.bigSphere).click();

    await expect(contourSegmentationPanel.panel.rows, '4 initial segments').toHaveCount(4);

    const combineContours = rightPanelPageObject.contourSegmentationPanel.combineContours;

    await combineContours.open();
    await combineContours.selectOperation('subtract');
    await combineContours.selectSegmentA(segments.bigSphere);
    await combineContours.selectSegmentB(segments.smallSphere);
    await combineContours.enableCreateNewSegment();
    let viewportRenderCycle = waitForViewportRenderCycle(page);
    await combineContours.apply();
    await viewportRenderCycle;

    await expect(contourSegmentationPanel.panel.rows).toHaveCount(5);
    await expect(contourSegmentationPanel.panel.nthSegment(4).title).toHaveText(segments.result);

    await contourSegmentationPanel.segmentsVisibilityToggle.click();

    viewportRenderCycle = waitForViewportRenderCycle(page);
    await contourSegmentationPanel.panel.segmentByText(segments.result).toggleVisibility();
    await viewportRenderCycle;

    await checkForViewportScreenshot({
      page,
      viewport: activeViewport,
      screenshotPath:
        screenShotPaths.contourCombineOperations.subtractBigSphereMinusSmallSphereResult,
    });
  });
});

test.describe('Merge operation', () => {
  test('merge Big Sphere with Small Sphere (nested, no edge crossing) produces the Big Sphere shape', async ({
    page,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const contourSegmentationPanel = rightPanelPageObject.contourSegmentationPanel;

    const activeViewport = await viewportPageObject.active;
    await activeViewport.pane.dblclick();

    await contourSegmentationPanel.config.open();

    await contourSegmentationPanel.config.display.fillAndOutline.click();

    await contourSegmentationPanel.panel.segmentByText(segments.bigSphere).click();

    await expect(contourSegmentationPanel.panel.rows, '4 initial segments').toHaveCount(4);

    const combineContours = rightPanelPageObject.contourSegmentationPanel.combineContours;

    await combineContours.open();
    await combineContours.selectOperation('merge');
    await combineContours.selectSegmentA(segments.bigSphere);
    await combineContours.selectSegmentB(segments.smallSphere);
    await combineContours.enableCreateNewSegment();
    let viewportRenderCycle = waitForViewportRenderCycle(page);
    await combineContours.apply();
    await viewportRenderCycle;

    await expect(contourSegmentationPanel.panel.rows).toHaveCount(5);
    await expect(contourSegmentationPanel.panel.nthSegment(4).title).toHaveText(segments.result);

    await contourSegmentationPanel.segmentsVisibilityToggle.click();

    viewportRenderCycle = waitForViewportRenderCycle(page);
    await contourSegmentationPanel.panel.segmentByText(segments.result).toggleVisibility();
    await viewportRenderCycle;

    const resultPaths = activeViewport.svg('path');
    await expect(resultPaths, 'Expected one contour path for the merge result').toHaveCount(1);

    await checkForViewportScreenshot({
      page,
      viewport: activeViewport,
      screenshotPath: screenShotPaths.contourCombineOperations.mergeBigSphereSmallSphereResult,
    });
  });
});
