import type { JSHandle } from '@playwright/test';

import type { IViewportPageObject } from './pages/ViewportPageObject';
import {
  addOHIFGlobalCustomizations,
  drawFreehandContour,
  expect,
  expectNoUncaughtErrors,
  getSvgAttribute,
  recordUncaughtErrors,
  stopRecordingUncaughtErrors,
  test,
  type UncaughtErrorRecorder,
  visitStudy,
  waitForViewportsRendered,
} from './utils';
import { expectRowLocked, expectRowUnlocked } from './utils/assertions';
import { simulateNormalizedDragOnElement } from './utils/simulateDragOnElement';

const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';

test('should not allow contours to be edited in basic viewer mode', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 2000);

  await rightPanelPageObject.toggle();
  await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
  // Wait for the segmentation to be loaded.
  await page.waitForTimeout(5000);

  await DOMOverlayPageObject.viewport.segmentationHydration.yes.click();

  // Wait for the segmentation to hydrate.
  await page.waitForTimeout(5000);

  const svgPathLocatorPreEdit = (await viewportPageObject.getById('default')).svg();

  expect(
    await svgPathLocatorPreEdit.count(),
    'Expected exactly 1 path element in the viewport'
  ).toBe(1);

  const expectedPathCommands = await svgPathLocatorPreEdit.getAttribute('d');

  // Try to drag one of the edges of the rectangular contour.
  await simulateNormalizedDragOnElement({
    locator: svgPathLocatorPreEdit,
    start: { x: 0.1, y: 0 },
    end: { x: 0.1, y: -0.2 },
  });

  const svgPathLocatorPostEdit = (await viewportPageObject.getById('default')).svg();

  expect(
    await svgPathLocatorPostEdit.getAttribute('d'),
    'Expected the path commands to be the same as the pre-edit path commands'
  ).toBe(expectedPathCommands);
});

test('should not allow contours to be edited when panelSegmentation.disableEditing is true', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const mode = 'segmentation';
  await visitStudy(page, studyInstanceUID, mode, 2000);

  await rightPanelPageObject.toggle();
  await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
  // Wait for the segmentation to be loaded.
  await page.waitForTimeout(5000);

  // disable editing of segmentations via the customization service
  await addOHIFGlobalCustomizations(page, {
    'panelSegmentation.disableEditing': true,
  });

  await DOMOverlayPageObject.viewport.segmentationHydration.yes.click();

  // Wait for the segmentation to hydrate.
  await page.waitForTimeout(5000);

  const svgPathLocatorPreEdit = (await viewportPageObject.getById('default')).svg();

  expect(
    await svgPathLocatorPreEdit.count(),
    'Expected exactly 1 path element in the viewport'
  ).toBe(1);

  const expectedPathCommands = await svgPathLocatorPreEdit.getAttribute('d');

  // Try to drag one of the edges of the rectangular contour.
  await simulateNormalizedDragOnElement({
    locator: svgPathLocatorPreEdit,
    start: { x: 0.1, y: 0 },
    end: { x: 0.1, y: -0.2 },
  });

  const svgPathLocatorPostEdit = (await viewportPageObject.getById('default')).svg();

  expect(
    await svgPathLocatorPostEdit.getAttribute('d'),
    'Expected the path commands to be the same as the pre-edit path commands'
  ).toBe(expectedPathCommands);
});

test('should allow contours to be edited when panelSegmentation.disableEditing is false', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const mode = 'segmentation';
  await visitStudy(page, studyInstanceUID, mode, 2000);

  await rightPanelPageObject.toggle();
  await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
  // Wait for the segmentation to be loaded.
  await page.waitForTimeout(5000);

  // disable editing of segmentations via the customization service
  await addOHIFGlobalCustomizations(page, {
    'panelSegmentation.disableEditing': false,
  });

  await DOMOverlayPageObject.viewport.segmentationHydration.yes.click();

  // Wait for the segmentation to hydrate.
  await page.waitForTimeout(5000);

  const svgPathLocatorPreEdit = (await viewportPageObject.getById('default')).svg('path');

  expect(
    await svgPathLocatorPreEdit.count(),
    'Expected exactly 1 path element in the viewport'
  ).toBe(1);

  const preEditPathCommands = await svgPathLocatorPreEdit.getAttribute('d');

  // Try to drag one of the edges of the rectangular contour.
  await simulateNormalizedDragOnElement({
    locator: svgPathLocatorPreEdit,
    start: { x: 0.1, y: 0 },
    end: { x: 0.1, y: -0.2 },
  });

  const svgPathLocatorPostEdit = (await viewportPageObject.getById('default')).svg('path');

  expect(
    await svgPathLocatorPostEdit.getAttribute('d'),
    'Not expecting the path commands to be the same as the pre-edit path commands'
  ).not.toBe(preEditPathCommands);
});

test.describe('Sculptor on a locked contour segment', () => {
  // Regression tests for https://github.com/OHIF/Viewers/issues/6516.

  // Started at the end of beforeEach, once the page has navigated (navigating
  // discards the recorder) and the contour is drawn. Each worker has its own copy
  // and runs one test at a time, so tests never share it.
  let uncaughtErrors: JSHandle<UncaughtErrorRecorder> | undefined;

  // Presses inside the contour and drags out across its top edge. The sculptor
  // cursor is small (at most 1/24 of the viewport), so the stroke has to cross the
  // contour line to move it.
  const sculpt = (viewport: IViewportPageObject) =>
    viewport.normalizedPathDragAt({
      path: [
        { x: 0.5, y: 0.5 },
        { x: 0.5, y: 0.3 },
      ],
    });

  // Draws a single contour rather than using the RTSTRUCT above: the sculptor would
  // pick one of its other segments' contours instead, even when they are hidden.
  test.beforeEach(async ({ page, rightPanelPageObject, viewportPageObject }) => {
    const sculptStudyInstanceUID = '1.3.12.2.1107.5.2.32.35162.30000015050317233592200000046';
    await visitStudy(page, sculptStudyInstanceUID, 'segmentation', 2000);
    await waitForViewportsRendered(page);

    const segmentationPanel = rightPanelPageObject.contourSegmentationPanel;
    await segmentationPanel.addSegmentation();
    await expect(segmentationPanel.panel.rows, 'Expected the default segment row').toHaveCount(1);
    await waitForViewportsRendered(page);

    const viewport = await viewportPageObject.active;
    await drawFreehandContour({
      segmentationPanel,
      viewport,
      path: [
        { x: 0.4, y: 0.4 },
        { x: 0.6, y: 0.4 },
        { x: 0.6, y: 0.6 },
        { x: 0.4, y: 0.6 },
        { x: 0.4, y: 0.4 },
      ],
    });
    await expect(viewport.svg('path'), 'Expected exactly one contour path').toHaveCount(1);

    uncaughtErrors = await recordUncaughtErrors(page);
  });

  test.afterEach(async () => {
    // Nothing to stop if beforeEach failed before recording started.
    if (uncaughtErrors) {
      await stopRecordingUncaughtErrors(uncaughtErrors);
      uncaughtErrors = undefined;
    }
  });

  test('should ignore the sculptor on a locked contour segment without throwing', async ({
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const segmentationPanel = rightPanelPageObject.contourSegmentationPanel;
    const segment0 = segmentationPanel.panel.nthSegment(0);
    const viewport = await viewportPageObject.active;

    const originalPathD = await getSvgAttribute({
      viewportPageObject,
      svgInnerElement: 'path',
      attributeName: 'd',
    });
    expect(originalPathD, 'Expected a visible SVG path for the contour').not.toBeNull();

    await segment0.actions.toggleLock();
    await expectRowLocked(segment0);

    // The sculptor has never sculpted anything, so the locked contour is its only candidate.
    await segmentationPanel.tools.sculptor.click();
    await sculpt(viewport);

    await expectNoUncaughtErrors(
      uncaughtErrors,
      'Expected the sculptor to raise no uncaught errors'
    );
    expect(
      await getSvgAttribute({ viewportPageObject, svgInnerElement: 'path', attributeName: 'd' }),
      'Expected the locked contour to be unchanged by the sculptor'
    ).toBe(originalPathD);

    // Unlocked, the same stroke must change the contour: proves the stroke above
    // reached the contour, and was refused only because it was locked.
    await segment0.actions.toggleLock();
    await expectRowUnlocked(segment0);
    await sculpt(viewport);

    expect(
      await getSvgAttribute({ viewportPageObject, svgInnerElement: 'path', attributeName: 'd' }),
      'Expected the unlocked contour to be changed by the sculptor'
    ).not.toBe(originalPathD);
  });

  test('should not resume sculpting a contour segment that was locked after it was sculpted', async ({
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const segmentationPanel = rightPanelPageObject.contourSegmentationPanel;
    const segment0 = segmentationPanel.panel.nthSegment(0);
    const viewport = await viewportPageObject.active;

    const originalPathD = await getSvgAttribute({
      viewportPageObject,
      svgInnerElement: 'path',
      attributeName: 'd',
    });

    // Sculpt the unlocked contour, so the sculptor remembers it as the last one edited.
    await segmentationPanel.tools.sculptor.click();
    await sculpt(viewport);

    const sculptedPathD = await getSvgAttribute({
      viewportPageObject,
      svgInnerElement: 'path',
      attributeName: 'd',
    });
    expect(sculptedPathD, 'Expected the unlocked contour to be changed by the sculptor').not.toBe(
      originalPathD
    );

    await segment0.actions.toggleLock();
    await expectRowLocked(segment0);

    await sculpt(viewport);

    await expectNoUncaughtErrors(
      uncaughtErrors,
      'Expected the sculptor to raise no uncaught errors'
    );
    expect(
      await getSvgAttribute({ viewportPageObject, svgInnerElement: 'path', attributeName: 'd' }),
      'Expected the locked contour to be unchanged by the sculptor'
    ).toBe(sculptedPathD);
  });
});
