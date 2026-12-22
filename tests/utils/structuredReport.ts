import type { Page } from '@playwright/test';
import { expect } from 'playwright-test-coverage';
import type { DOMOverlayPageObject, LeftPanelPageObject, RightPanelPageObject } from '../pages';
import { getPaneFindings, getPaneView, getStoredAnnotations, getWorkingCopies } from './findings';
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
  const badge = overlay.viewport.findingsBadge('default');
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
  expect(await getWorkingCopies(page)).toEqual([]);

  /** Load makes the findings editable measurements of the viewer, and the badge goes. */
  async function load() {
    const before = await getPaneView(page, 'default');
    await badge.load.click();
    await expect(badge.locator).toHaveCount(0);
    await expect(right.measurementsPanel.panel.rows).toHaveCount(count);
    await waitForViewportsRendered(page);
    expect(await getPaneView(page, 'default')).toEqual(before);
    const [copy] = await getWorkingCopies(page);
    expect(copy).toMatchObject({ kind: 'annotation', sourceId: reportId, dirty: false });
    const annotations = await getStoredAnnotations(page, copy.collectionId);
    expect(annotations).toHaveLength(count);
    const seen = new Set(originals.map(row => row.annotationUID));
    expect(annotations.some(row => seen.has(row.annotationUID))).toBe(false);
    expect(await getStoredAnnotations(page, reportId)).toEqual(originals);
    const pane = await getPaneFindings(page, 'default');
    expect(pane.editing).toBe(true);
    const editable = pane.annotations.filter(row => row.collectionId === copy.collectionId);
    expect(editable).toHaveLength(count);
    for (const row of editable) {
      expect(row).toMatchObject({ mode: 'edit', readOnly: false });
    }
    expect(pane.annotations.some(row => row.collectionId === reportId && row.wouldDraw)).toBe(
      false
    );
    return annotations;
  }

  return { reportId, badge, originals, load };
}
