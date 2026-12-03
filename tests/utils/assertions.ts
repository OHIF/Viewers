import { Locator, Page } from '@playwright/test';
import { expect } from 'playwright-test-coverage';

import { DOMOverlayPageObject, type MainToolbarPageObject } from '../pages';
import type { SegmentationSelect } from '../pages/RightPanelPageObject';
import {
  compareViewportCanvasStats,
  getViewportCanvasStats,
  type ViewportCanvasStats,
} from './getViewportCanvasStats';

/**
 * Asserts the number of Modality Load Badges present on the page.
 */
export async function assertNumberOfModalityLoadBadges({
  page,
  expectedCount,
}: {
  page: Page;
  expectedCount: number;
}) {
  const domOverlayPageObject = new DOMOverlayPageObject(page);
  const count = await domOverlayPageObject.viewport.getModalityLoadBadgeCount();

  expect(count).toBe(expectedCount);
}

/**
 * Asserts that one bounding box is completely contained within another.
 * Checks that all edges of the inner box are within the outer box boundaries.
 */
export async function assertBoundingBoxIsContainedWithin({
  innerBox,
  outerBox,
  innerBoxLabel = 'inner element',
  outerBoxLabel = 'outer element',
}: {
  innerBox: { x: number; y: number; width: number; height: number } | null;
  outerBox: { x: number; y: number; width: number; height: number } | null;
  innerBoxLabel?: string;
  outerBoxLabel?: string;
}) {
  expect(innerBox).not.toBeNull();
  expect(outerBox).not.toBeNull();

  if (!outerBox || !innerBox) {
    return;
  }

  expect(
    innerBox.x,
    `${innerBoxLabel} left edge should be within ${outerBoxLabel}`
  ).toBeGreaterThanOrEqual(outerBox.x);

  expect(
    innerBox.y,
    `${innerBoxLabel} top edge should be within ${outerBoxLabel}`
  ).toBeGreaterThanOrEqual(outerBox.y);

  expect(
    innerBox.x + innerBox.width,
    `${innerBoxLabel} right edge should be within ${outerBoxLabel}`
  ).toBeLessThanOrEqual(outerBox.x + outerBox.width);

  expect(
    innerBox.y + innerBox.height,
    `${innerBoxLabel} bottom edge should be within ${outerBoxLabel}`
  ).toBeLessThanOrEqual(outerBox.y + outerBox.height);
}

export async function expectRowSelected(rowObject) {
  await expect(rowObject.locator).toContainClass('bg-popover');
}

export async function expectRowLocked(rowObject: { lockIcon: Locator }) {
  await expect(rowObject.lockIcon, 'Expected the row to show the lock icon').toHaveCount(1);
}

export async function expectRowUnlocked(rowObject: { lockIcon: Locator }) {
  await expect(rowObject.lockIcon, 'Expected the row to not show the lock icon').toHaveCount(0);
}

export async function expectRowNotSelected(rowObject) {
  await expect(rowObject.locator).not.toContainClass('bg-popover');
}

// Asserts which of the header Undo and Redo buttons are enabled.
export async function expectUndoRedoState({
  mainToolbarPageObject,
  undo,
  redo,
}: {
  mainToolbarPageObject: MainToolbarPageObject;
  undo: boolean;
  redo: boolean;
}) {
  await expect(mainToolbarPageObject.undo.button).toBeEnabled({ enabled: undo });
  await expect(mainToolbarPageObject.redo.button).toBeEnabled({ enabled: redo });
}

// Opens the segmentation selector, asserts its options match `labels`, then closes it.
export async function expectSegmentationLabels(
  segmentationSelect: SegmentationSelect,
  labels: string[]
) {
  const options = await segmentationSelect.getSegmentationLabels();
  await expect(options).toHaveText(labels);
  await segmentationSelect.close();
}

// The three viewport assertions below read the pixels on the viewport's canvas, so they check
// what is drawn without a screenshot baseline. Measured on stack and MPR viewports: a canvas
// that is drawn again without a change moves 0 grid cells, and the smallest real change (a
// one-slice scroll) moves 19% of them.

// Asserts that the viewport shows an image, not a black or blank canvas.
export async function expectViewportNotBlack({
  page,
  viewportId = 'default',
  minNonBlackRatio = 0.01,
}: {
  page: Page;
  viewportId?: string;
  minNonBlackRatio?: number;
}) {
  await expect
    .poll(async () => (await getViewportCanvasStats({ page, viewportId })).nonBlackRatio, {
      message: `Expected viewport ${viewportId} to not be black`,
    })
    .toBeGreaterThan(minNonBlackRatio);
}

const getChangedCellRatio = async ({
  page,
  viewportId,
  before,
  cellTolerance,
}: {
  page: Page;
  viewportId: string;
  before: ViewportCanvasStats;
  cellTolerance?: number;
}) => {
  const after = await getViewportCanvasStats({ page, viewportId, gridSize: before.gridSize });
  return compareViewportCanvasStats({ before, after, cellTolerance }).changedCellRatio;
};

// Asserts that the viewport's image differs from an earlier read of a canvas.
export async function expectViewportChanged({
  page,
  viewportId = 'default',
  before,
  minChangedCellRatio = 0.05,
}: {
  page: Page;
  viewportId?: string;
  before: ViewportCanvasStats;
  minChangedCellRatio?: number;
}) {
  await expect
    .poll(() => getChangedCellRatio({ page, viewportId, before }), {
      message: `Expected the image in viewport ${viewportId} to change`,
    })
    .toBeGreaterThan(minChangedCellRatio);
}

// Asserts that the viewport's image matches an earlier read of a canvas. It passes as soon as
// the two match, so after an action call it once the action's own effect has been asserted.
export async function expectViewportUnchanged({
  page,
  viewportId = 'default',
  before,
  maxChangedCellRatio = 0.01,
  cellTolerance,
}: {
  page: Page;
  viewportId?: string;
  before: ViewportCanvasStats;
  maxChangedCellRatio?: number;
  cellTolerance?: number;
}) {
  await expect
    .poll(() => getChangedCellRatio({ page, viewportId, before, cellTolerance }), {
      message: `Expected the image in viewport ${viewportId} to match the earlier one`,
    })
    .toBeLessThanOrEqual(maxChangedCellRatio);
}
