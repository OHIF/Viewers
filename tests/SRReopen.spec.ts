import { openReport } from './utils/structuredReport';
import { getPaneFindings, getStoredAnnotations, getWorkingCopies } from './utils/findings';
import { addLengthMeasurement, addOHIFConfiguration, expect, test, visitStudy } from './utils';

const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.7310.5101.860473186348887719777907797922';

test('reopens the original report and resumes its existing copy without duplicating findings', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
}) => {
  await visitStudy(page, studyInstanceUID, 'viewer', 2000);
  const report = await openReport(
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    rightPanelPageObject,
    2
  );
  const copy = await report.editCopy();
  const panel = rightPanelPageObject.measurementsPanel.panel;
  await panel.nthMeasurement(1).click();
  await leftPanelPageObject.loadSeriesByModality('SR');
  await expect(report.badge.locator).toContainText('SR · Read only');
  await expect(panel.rows).toHaveCount(2);
  expect(await getStoredAnnotations(page, report.reportId)).toEqual(report.originals);
  expect(await report.editCopy()).toEqual(copy);
  expect(await getWorkingCopies(page)).toHaveLength(1);
});

test('simplified tracking keeps unsaved measurements while opening a report for review', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
}) => {
  await addOHIFConfiguration(page, { measurementTrackingMode: 'simplified' });
  await visitStudy(page, studyInstanceUID, 'viewer', 2000);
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
});
