import { openReport } from './utils/structuredReport';
import {
  getPaneFindings,
  getPaneIds,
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

type ViewerWindow = { services: AppTypes.Services };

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
  // Swapping the current overlay for its saved revision must not hide both.
  await dataOverlay.overlaySegmentationRows.click();
  await expect(page.getByRole('option')).toHaveCount(2);
  await page.getByRole('option').last().click();
  await expect(dataOverlay.overlaySegmentationRows).toHaveCount(1);
  await expectLoaded();
  await dataOverlay.openAddSegmentationDropdown();
  await page.getByRole('option').first().click();
  await dataOverlay.toggle();
  await expectLoaded();
});

test('Segmentation mode saves a report and deletes it without leaving a pending edit', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
}) => {
  await visitRenderedStudy(page, studyInstanceUID, 'segmentation');
  await leftPanelPageObject.loadSeriesByModality('SR');
  const badge = DOMOverlayPageObject.viewport.openedBadge('default');
  await expect(badge.load.button).toBeVisible({ timeout: 30_000 });
  const report = await getPaneFindings(page, 'default');
  const reportId = report.openedDisplaySetUID;
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);

  // This mode uses the plain measurement panel, not the tracking workflow.
  await page.getByTestId('panelMeasurement-btn').click();
  const rows = page.locator('[data-cy^="measurement-table-row-"]');
  await expect(rows).toHaveCount(2);
  await rows.first().getByTestId('actionsMenuTrigger').click();
  await page.getByTestId('Rename').click();
  await DOMOverlayPageObject.dialog.input.fillAndSave('Report edit');
  await expect.poll(() => blocksUnload(page)).toBe(true);

  const savedRow = await confirmStoreLocally(page, reportId);
  await page.getByTestId('save-measurements').click();
  await page.getByTestId('input-dialog-save-button').click();
  await expect.poll(() => blocksUnload(page)).toBe(false);
  const savedId = await savedRow('SR');
  await page.locator(`[id="thumbnail-${savedId}"]`).dblclick();
  await expect(rows.filter({ hasText: 'Report edit' })).toHaveCount(1);
  expect(await getStoredAnnotations(page, reportId)).toHaveLength(2);
  await expect(badge.locator).toHaveCount(0);

  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(rows).toHaveCount(0);
  await expect.poll(() => getStoredAnnotations(page, reportId)).toEqual([]);
  expect((await getPaneFindings(page, 'default')).collections[reportId]).toBeUndefined();
  expect(await blocksUnload(page)).toBe(false);
});

test('a report loaded in a locked viewport can be unlocked in an editable viewport', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await visitRenderedStudy(page, studyInstanceUID);
  await mainToolbarPageObject.layoutSelection.grid(2, 1).click();
  await expect.poll(() => getPaneIds(page)).toHaveLength(2);
  const [locked, editor] = await getPaneIds(page);
  await page.evaluate(id => {
    const grid = (window as unknown as ViewerWindow).services.viewportGridService;
    grid.update(id, { display: { editing: false } });
    grid.setActiveViewportId(id);
  }, locked);
  await leftPanelPageObject.loadSeriesByModality('SR');
  const badge = DOMOverlayPageObject.viewport.openedBadge(locked);
  await expect(badge.load.button).toBeVisible({ timeout: 30_000 });
  const report = await getPaneFindings(page, locked);
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);
  await page.evaluate(
    id => (window as unknown as ViewerWindow).services.viewportGridService.setActiveViewportId(id),
    editor
  );
  await leftPanelPageObject.loadSeriesByModality('SR');
  const access = async (id: string) =>
    (await getPaneFindings(page, id))?.annotations.map(row => [row.annotationUID, row.mode]);
  expect(report.annotations).toHaveLength(2);
  const lockedRows = report.annotations.map(row => [row.annotationUID, 'view']);
  await expect.poll(() => access(editor)).toEqual(lockedRows);
  await expect(DOMOverlayPageObject.viewport.openedBadges).toHaveCount(0);

  const { dataOverlay } = (await viewportPageObject.getById(editor)).overlayMenu;
  await dataOverlay.toggle();
  await dataOverlay.menu.locator('[data-cy^="overlay-ds-more-button-"]').click();
  await page.getByRole('menuitem', { name: 'Load', exact: true }).click();
  await dataOverlay.toggle();
  await expect
    .poll(() => access(editor))
    .toEqual(report.annotations.map(row => [row.annotationUID, 'edit']));
  expect(await access(locked)).toEqual(lockedRows);
  expect(await blocksUnload(page)).toBe(false);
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
