import { openReport } from './utils/structuredReport';
import { getPaneFindings, getStoredAnnotations, getWorkingCopies } from './utils/findings';
import {
  addLengthMeasurement,
  addOHIFConfiguration,
  expect,
  test,
  visitRenderedStudy,
} from './utils';

const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.7310.5101.860473186348887719777907797922';

test('reopening an SR or its saved revision resumes one copy without duplicate findings', async ({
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
  const copy = await report.load();
  const panel = rightPanelPageObject.measurementsPanel.panel;
  await panel.nthMeasurement(1).click();
  await leftPanelPageObject.loadSeriesByModality('SR');
  await expect(report.badge.locator).toContainText('SR · Read only');
  await expect(panel.rows).toHaveCount(2);
  expect(await getStoredAnnotations(page, report.reportId)).toEqual(report.originals);
  expect(await report.load()).toEqual(copy);
  const working = await getWorkingCopies(page);
  expect(working).toHaveLength(1);
  await panel.nthMeasurement(0).actions.rename('Revised finding');
  await expect.poll(() => getWorkingCopies(page)).toMatchObject([{ dirty: true }]);

  // Simulate only the archive receipt. OHIF still writes and reads the DICOM report.
  const savedId = await page.evaluate(async workingCopyId => {
    const { commandsManager, extensionManager, services } = window as any;
    const [archive] = extensionManager.getDataSources('ohif');
    const { dicom } = archive.store;
    archive.store.dicom = async ({ SOPInstanceUID }) => ({ SOPInstanceUID });
    try {
      const { displaySetInstanceUID } = await commandsManager.runCommand(
        'saveStructuredReportCopy',
        { workingCopyId, dataSource: 'ohif' }
      );
      await services.viewportGridService.open('default', displaySetInstanceUID);
      return displaySetInstanceUID;
    } finally {
      archive.store.dicom = dicom;
    }
  }, working[0].id);
  expect(savedId).toBeTruthy();
  expect(savedId).not.toBe(report.reportId);

  // The read-only report and the editable copy each draw once, in turn.
  const drawn = async () => {
    const { annotations } = await getPaneFindings(page, 'default');
    return [...new Set(annotations.filter(row => row.wouldDraw).map(row => row.collectionId))];
  };
  await expect(report.badge.locator).toContainText('SR · Read only');
  await expect.poll(drawn).toEqual([savedId]);
  await expect(panel.rows.filter({ hasText: 'Revised finding' })).toHaveCount(1);
  await report.badge.load.click();
  await expect(report.badge.locator).toHaveCount(0);
  await expect.poll(drawn).toEqual([working[0].collectionId]);
  await expect(panel.rows.filter({ hasText: 'Revised finding' })).toHaveCount(1);
  expect(await getWorkingCopies(page)).toEqual(working);

  // The overlay menu shows a stored version in place of the copy, and Close returns the copy.
  const { dataOverlay } = (await viewportPageObject.getById('default')).overlayMenu;
  await dataOverlay.toggle();
  await dataOverlay.openAddSegmentationDropdown();
  await page.getByRole('option').first().click();
  await expect(report.badge.locator).toContainText('SR · Read only');
  await dataOverlay.toggle();
  await expect(panel.rows).toHaveCount(2);
  const [added, ...others] = await drawn();
  expect(others).toEqual([]);
  expect([report.reportId, savedId]).toContain(added);
  await report.badge.close.click();
  await expect.poll(drawn).toEqual([working[0].collectionId]);
  await expect(panel.rows).toHaveCount(2);
  expect((await getPaneFindings(page, 'default')).editing).toBe(true);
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
  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  await expect(badge.locator).toContainText('SR · Read only');
  const review = await getPaneFindings(page, 'default');
  expect(review.editing).toBe(false);
  expect(await getStoredAnnotations(page, review.openedDisplaySetUID)).toHaveLength(2);
  expect(await getStoredAnnotations(page, annotation.collectionId)).toEqual([
    { annotationUID: originals[0], toolName: 'Length' },
  ]);
  expect(await dirty()).toEqual(originals);
  expect(await getWorkingCopies(page)).toEqual([]);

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
  await expect.poll(() => getWorkingCopies(page)).toEqual([]);
  expect(await dirty()).toEqual(originals);
  await page.getByTestId('return-to-work-list').click();
  await page.getByTestId('discard-changes').click();
  await page.waitForURL(url => url.pathname === '/');
});
