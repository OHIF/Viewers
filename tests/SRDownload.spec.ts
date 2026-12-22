import fs from 'node:fs';
import dcmjs from 'dcmjs';
import { expect, test, visitRenderedStudy } from './utils';
import { downloadAsString } from './utils/download';
import { openReport } from './utils/structuredReport';
import { getPaneFindings, getStoredAnnotations, blocksUnload } from './utils/findings';

const sequence = value => (!value ? [] : Array.isArray(value) ? value : [value]);
const concept = item => sequence(item.ConceptNameCodeSequence)[0]?.CodeValue;

test('a downloaded SR keeps both tracking identifiers, the edited label and a hidden finding', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
}) => {
  const study = '1.3.6.1.4.1.14519.5.2.1.7695.4007.324475281161490036195179843543';
  await visitRenderedStudy(page, study);
  const report = await openReport(
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    rightPanelPageObject,
    2
  );
  const ids = await page.evaluate(
    originals =>
      originals.map(({ annotationUID }) => {
        const { data } = (window as any).cornerstoneTools.annotation.state.getAnnotation(
          annotationUID
        );
        return data.TrackingUniqueIdentifier;
      }),
    report.originals
  );
  expect(ids.every(Boolean)).toBe(true);

  const sourceImages = await page.evaluate(id => {
    const { displaySetService, userAuthenticationService } = (window as any).services;
    userAuthenticationService.setUser({ profile: { given_name: 'Eve', family_name: 'Editor' } });
    const root = Array.from<any>(displaySetService.getDisplaySetByUID(id).instance.ContentSequence);
    const library = root.find(
      item =>
        (item.ConceptNameCodeSequence?.[0] ?? item.ConceptNameCodeSequence)?.CodeValue === '111028'
    );
    const imageUIDs: string[] = [];
    JSON.stringify(library, (key, value) => {
      if (key === 'ReferencedSOPInstanceUID') imageUIDs.push(String(value));
      return value;
    });
    return imageUIDs;
  }, report.reportId);
  expect(sourceImages).toHaveLength(2);
  const loaded = await report.load();
  const panel = rightPanelPageObject.measurementsPanel.panel;
  const first = panel.nthMeasurement(0);
  const second = panel.nthMeasurement(1);
  await first.actions.rename('Revised length');
  await expect(first.title).toHaveText('Revised length');
  await second.toggleVisibility();
  await expect
    .poll(async () => {
      const pane = await getPaneFindings(page, 'default');
      return pane.annotations.find(row => row.annotationUID === loaded[1].annotationUID)?.visible;
    })
    .toBe(false);

  // The CSV has the two findings of the panel, including the hidden one.
  const csvDownload = page.waitForEvent('download');
  await panel.locator.getByRole('button', { name: 'CSV' }).click();
  const [, ...csvRows] = (await downloadAsString(await csvDownload)).split('\n');
  expect(
    csvRows.map(row => ['Revised length', 'Label1', 'Label2'].find(label => row.includes(label)))
  ).toEqual(['Revised length', 'Label2']);

  await panel.save();
  const download = page.waitForEvent('download', { timeout: 20000 });
  await page.getByTestId('report-download-button').click();
  const path = await (await download).path();
  const bytes = fs.readFileSync(path);
  const { dict } = dcmjs.data.DicomMessage.readFile(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  );
  const dataset = dcmjs.data.DicomMetaDictionary.naturalizeDataset(dict);
  expect(dataset.StudyInstanceUID).toBe(study);
  const root = sequence(dataset.ContentSequence);
  const observer = root.find(item => concept(item) === '121008');
  expect(JSON.stringify(observer.PersonName)).toContain('Editor^Eve');
  const library = root.find(item => concept(item) === '111028');
  for (const uid of sourceImages) {
    expect(JSON.stringify(library)).toContain(uid);
  }
  const measurements = root.find(item => concept(item) === '126010');
  const groups = sequence(measurements.ContentSequence).filter(item => concept(item) === '125007');
  const uids = groups.map(
    group => sequence(group.ContentSequence).find(item => concept(item) === '112040')?.UID
  );
  expect(uids.sort()).toEqual(ids.sort());
  const groupText = groups.map(group => JSON.stringify(group.ContentSequence)).join(' ');
  const revised = groups.find(group => JSON.stringify(group).includes('Revised length'));
  const unchanged = groups.find(group => JSON.stringify(group).includes('Label2'));
  expect(sequence(revised.ContentSequence).some(item => concept(item) === '121008')).toBe(false);
  expect(sequence(unchanged.ContentSequence).some(item => concept(item) === '121008')).toBe(true);
  expect(groupText).toContain('Revised length');
  expect(groupText).toContain('Label2');
  expect(groupText).not.toContain('Label1');
  expect(sequence(dataset.CurrentRequestedProcedureEvidenceSequence)).not.toHaveLength(0);
  expect(sequence(dataset.PredecessorDocumentsSequence)).not.toHaveLength(0);

  // A download does not confirm persistence in an archive.
  expect(await blocksUnload(page)).toBe(true);
  expect(await getStoredAnnotations(page, report.reportId)).toEqual(report.originals);

  await panel.deleteAll();
  await page.getByTestId('keep-editing').click();
  await expect(first.title).toHaveText('Revised length');
  await panel.deleteAll();
  await page.getByTestId('discard-changes').click();
  await expect.poll(() => getStoredAnnotations(page, report.reportId)).toEqual([]);
  await expect(panel.rows).toHaveCount(0);
  await expect.poll(() => blocksUnload(page)).toBe(false);
  await leftPanelPageObject.loadSeriesByModality('SR');
  await expect(report.badge.locator).toContainText('SR · Read only');
  await expect(panel.rows).toHaveCount(2);
  await expect(first.title).toHaveText('Label1');
  expect(await getStoredAnnotations(page, report.reportId)).toHaveLength(report.originals.length);
});
