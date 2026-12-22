import type { Locator } from '@playwright/test';

import type { IViewportPageObject } from './pages/ViewportPageObject';
import {
  addOHIFGlobalCustomizations,
  drawFreehandContour,
  expect,
  readWhenSettled,
  test,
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
  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  await expect(badge.locator).toContainText('RTSTRUCT · Read only', { timeout: 30000 });
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
  // Loading ends the review. It does not make the contours editable.
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);
  await expect(rightPanelPageObject.segmentationPanelStatus.readOnly).toContainText(
    'Read-only RTSTRUCT'
  );
  await expect(rightPanelPageObject.segmentationPanelStatus.load.button).toHaveCount(0);
  await waitForViewportsRendered(page);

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
  await addOHIFGlobalCustomizations(page, {
    'panelSegmentation.disableEditing': true,
  });
  await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  await expect(badge.locator).toContainText('RTSTRUCT · Read only', { timeout: 30000 });
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
  // Loading ends the review. It does not make the contours editable.
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);
  await expect(rightPanelPageObject.segmentationPanelStatus.readOnly).toContainText(
    'Read-only RTSTRUCT'
  );
  await expect(rightPanelPageObject.segmentationPanelStatus.load.button).toHaveCount(0);
  await waitForViewportsRendered(page);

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
  await addOHIFGlobalCustomizations(page, {
    'panelSegmentation.disableEditing': false,
  });
  await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  await expect(badge.locator).toContainText('RTSTRUCT · Read only', { timeout: 30000 });
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);
  await waitForViewportsRendered(page);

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

  // Presses inside the contour and drags out across its top edge, past the small sculptor cursor.
  const sculpt = (viewport: IViewportPageObject) =>
    viewport.normalizedPathDragAt({
      path: [
        { x: 0.5, y: 0.5 },
        { x: 0.5, y: 0.3 },
      ],
    });

  // Reads the path's `d` once two reads 250ms apart agree.
  const settledPathD = (path: Locator) =>
    readWhenSettled({
      read: () => path.getAttribute('d'),
      interval: 250,
      message: 'Expected the contour path to stop changing',
    });

  // One drawn contour, not the RTSTRUCT above: the sculptor picks its hidden segments' contours.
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
  });

  test('should ignore the sculptor on a locked contour segment without throwing', async ({
    page,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));

    const segmentationPanel = rightPanelPageObject.contourSegmentationPanel;
    const segment0 = segmentationPanel.panel.nthSegment(0);
    const viewport = await viewportPageObject.active;
    const path = viewport.svg('path');

    const originalPathD = await settledPathD(path);

    await segment0.actions.toggleLock();
    await expectRowLocked(segment0);

    // The sculptor has never sculpted anything, so the locked contour is its only candidate.
    await segmentationPanel.tools.sculptor.click();
    await sculpt(viewport);

    expect(
      await settledPathD(path),
      'Expected the locked contour to be unchanged by the sculptor'
    ).toBe(originalPathD);
    expect(pageErrors, 'Expected the sculptor to raise no uncaught errors').toEqual([]);

    // Unlocked, the same stroke changes the contour, so the stroke above did reach it.
    await segment0.actions.toggleLock();
    await expectRowUnlocked(segment0);
    await sculpt(viewport);

    await expect(
      path,
      'Expected the unlocked contour to be changed by the sculptor'
    ).not.toHaveAttribute('d', originalPathD);
  });

  test('should not resume sculpting a contour segment that was locked after it was sculpted', async ({
    page,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));

    const segmentationPanel = rightPanelPageObject.contourSegmentationPanel;
    const segment0 = segmentationPanel.panel.nthSegment(0);
    const viewport = await viewportPageObject.active;
    const path = viewport.svg('path');

    const originalPathD = await settledPathD(path);

    // Sculpt the unlocked contour, so the sculptor remembers it as the last one edited.
    await segmentationPanel.tools.sculptor.click();
    await sculpt(viewport);

    await expect(
      path,
      'Expected the unlocked contour to be changed by the sculptor'
    ).not.toHaveAttribute('d', originalPathD);
    const sculptedPathD = await settledPathD(path);

    await segment0.actions.toggleLock();
    await expectRowLocked(segment0);

    await sculpt(viewport);

    expect(
      await settledPathD(path),
      'Expected the locked contour to be unchanged by the sculptor'
    ).toBe(sculptedPathD);
    expect(pageErrors, 'Expected the sculptor to raise no uncaught errors').toEqual([]);
  });
});
