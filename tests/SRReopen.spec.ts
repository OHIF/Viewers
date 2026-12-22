import { openReport } from './utils/structuredReport';
import {
  getPaneFindings,
  getStoredAnnotations,
  blocksUnload,
  confirmStoreLocally,
} from './utils/findings';
import {
  addLengthMeasurement,
  addOHIFConfiguration,
  expect,
  test,
  visitRenderedStudy,
} from './utils';

const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.7310.5101.860473186348887719777907797922';

test('reopening an SR or its saved revision shows the same edited measurements once', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  await visitRenderedStudy(page, studyInstanceUID);
  const report = await openReport(
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    rightPanelPageObject,
    2
  );
  const loaded = await report.load();
  const panel = rightPanelPageObject.measurementsPanel.panel;
  await panel.nthMeasurement(1).click();
  await panel.nthMeasurement(0).actions.rename('Revised finding');
  await expect.poll(() => blocksUnload(page)).toBe(true);
  const expectLoaded = async () => {
    await expect(report.badge.locator).toHaveCount(0);
    await expect(panel.rows).toHaveCount(2);
    await expect(panel.rows.filter({ hasText: 'Revised finding' })).toHaveCount(1);
    const current = await getPaneFindings(page, 'default');
    expect(current.editing).toBe(true);
    expect(current.openedDisplaySetUID).toBeUndefined();
    expect(current.annotations.map(ann => ann.annotationUID).sort()).toEqual(
      loaded.map(ann => ann.annotationUID).sort()
    );
    for (const row of current.annotations) {
      expect(row).toMatchObject({ collectionId: report.reportId, mode: 'edit', readOnly: false });
    }
    expect(current.annotations.some(row => row.wouldDraw)).toBe(true);
  };
  await leftPanelPageObject.loadSeriesByModality('SR');
  await expectLoaded();
  expect(await blocksUnload(page)).toBe(true);

  const savedRow = await confirmStoreLocally(page, report.reportId);
  await panel.save();
  await page.getByTestId('input-dialog-save-button').click();
  await expect.poll(() => blocksUnload(page), { timeout: 30000 }).toBe(false);
  const savedId = await savedRow('SR');
  await page.locator(`[id="thumbnail-${savedId}"]`).dblclick();
  await expectLoaded();
  expect(await blocksUnload(page)).toBe(false);

  const { dataOverlay } = (await viewportPageObject.getById('default')).overlayMenu;
  await dataOverlay.toggle();
  await dataOverlay.openAddSegmentationDropdown();
  await page.getByRole('option').first().click();
  await dataOverlay.toggle();
  await expectLoaded();
});

test('simplified tracking keeps and protects unsaved measurements while a report is reviewed, edited and discarded', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
}) => {
  await addOHIFConfiguration(page, { measurementTrackingMode: 'simplified' });
  await visitRenderedStudy(page, studyInstanceUID);
  await addLengthMeasurement(page, { firstClick: [450, 180], secondClick: [550, 180] });
  const dirty = () =>
    page.evaluate(() =>
      (window as any).services.measurementService
        .getMeasurements()
        .filter(m => m.isDirty && !m.isReadOnly)
        .map(m => m.uid)
    );
  await expect.poll(dirty).toHaveLength(1);
  const originals = await dirty();
  const [annotation] = (await getPaneFindings(page, 'default')).annotations;
  expect(annotation).toMatchObject({
    annotationUID: originals[0],
    mode: 'edit',
    toolName: 'Length',
  });

  await leftPanelPageObject.loadSeriesByModality('SR');
  const badge = DOMOverlayPageObject.viewport.openedBadge('default');
  await expect(badge.locator).toContainText('SR · Read only');
  const review = await getPaneFindings(page, 'default');
  expect(review.editing).toBe(false);
  expect(await getStoredAnnotations(page, review.openedDisplaySetUID)).toHaveLength(2);
  expect(await getStoredAnnotations(page, annotation.collectionId)).toEqual([
    { annotationUID: originals[0], toolName: 'Length' },
  ]);
  expect(await dirty()).toEqual(originals);
  expect(await blocksUnload(page)).toBe(true);

  // Load edits the two findings of the report. The drawing is listed apart from them.
  const { panel } = rightPanelPageObject.measurementsPanel;
  await rightPanelPageObject.toggle();
  await rightPanelPageObject.measurementsPanel.select();
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);
  await expect(panel.rows).toHaveCount(3);
  await expect(panel.locator).toContainText('Measurements not in this report (1)');
  await expect(panel.nthMeasurement(2).title).toHaveText('(empty)');
  await page.getByTestId('return-to-work-list').click();
  await page.getByTestId('keep-editing').click();

  // Deleting the report leaves the drawing in the viewer, and leaving still asks.
  await panel.deleteAll();
  await expect.poll(() => getStoredAnnotations(page, review.openedDisplaySetUID)).toEqual([]);
  expect(await blocksUnload(page)).toBe(true);
  expect(await dirty()).toEqual(originals);
  await page.getByTestId('return-to-work-list').click();
  await page.getByTestId('discard-changes').click();
  await page.waitForURL(url => url.pathname === '/');
});
