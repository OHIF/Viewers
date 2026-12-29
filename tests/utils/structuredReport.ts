import type { Page } from '@playwright/test';
import { expect } from 'playwright-test-coverage';
import type { DOMOverlayPageObject, LeftPanelPageObject, RightPanelPageObject } from '../pages';
import { getPaneFindings, getPaneView, getStoredAnnotations, blocksUnload } from './findings';
import { waitForViewportsRendered } from './waitForViewportsRendered';

/** Opening a report makes all its measurements available without a prompt or an import step. */
export async function openReport(
  page: Page,
  overlay: DOMOverlayPageObject,
  left: LeftPanelPageObject,
  right: RightPanelPageObject,
  count: number
) {
  await right.toggle();
  await right.measurementsPanel.select();
  await left.loadSeriesByModality('SR');
  const badge = overlay.viewport.openedBadge('default');
  await expect(badge.locator).toContainText('SR · Read only', { timeout: 30_000 });
  await expect(overlay.viewport.notifications).toHaveCount(0);
  await expect(right.measurementsPanel.panel.rows).toHaveCount(count);
  await waitForViewportsRendered(page, { timeout: 30_000 });
  const review = await getPaneFindings(page, 'default');
  expect(review).toMatchObject({ viewportType: 'planar', editing: false });
  const reportId = review.openedDisplaySetUID;
  expect(reportId).toBeTruthy();
  expect(review.sourceDisplaySetUID).not.toBe(reportId);
  const originals = await getStoredAnnotations(page, reportId);
  expect(originals).toHaveLength(count);
  expect(review.annotations).toHaveLength(count);
  for (const row of review.annotations) {
    expect(row).toMatchObject({ collectionId: reportId, mode: 'view', readOnly: true });
  }
  expect(await blocksUnload(page)).toBe(false);

  /** Load makes the findings editable measurements of the viewer, and the badge goes. */
  async function load() {
    const before = await getPaneView(page, 'default');
    await badge.load.click();
    await expect(badge.locator).toHaveCount(0);
    await expect(right.measurementsPanel.panel.rows).toHaveCount(count);
    await waitForViewportsRendered(page);
    expect(await getPaneView(page, 'default')).toEqual(before);
    const annotations = await getStoredAnnotations(page, reportId);
    expect(annotations).toEqual(originals);
    expect(await blocksUnload(page)).toBe(false);
    const pane = await getPaneFindings(page, 'default');
    expect(pane.editing).toBe(true);
    expect(pane.openedDisplaySetUID).toBeUndefined();
    expect(pane.annotations).toHaveLength(count);
    const editable = pane.annotations.filter(row => row.collectionId === reportId);
    expect(editable).toHaveLength(count);
    for (const row of editable) {
      expect(row).toMatchObject({ mode: 'edit', readOnly: false });
    }
    expect(editable.some(row => row.wouldDraw)).toBe(true);
    return annotations;
  }

  return { reportId, badge, originals, load };
}
