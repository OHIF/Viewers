import { waitForPetVolume } from './utils/tmtv';
import { expect, test, visitStudy } from './utils';
import { downloadAsString } from './utils/download';

test('exports each PET lesion and counts overlapping voxels once in the CSV totals', async ({
  page,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
  const mode = 'tmtv';
  await visitStudy(page, studyInstanceUID, mode);
  await waitForPetVolume(page);

  await rightPanelPageObject.tmtvPanel.addSegmentationButton.click();
  await rightPanelPageObject.tmtvPanel.tools.brush.click();

  const viewport = await viewportPageObject.getById('ctAXIAL');
  await viewport.normalizedClickAt([{ x: 0.5, y: 0.5 }]);

  // Place another lesion over the same voxels. The rows are independent
  // but the totals must be those of one brush imprint.
  const measuredLesions = () =>
    page.evaluate(
      () =>
        (window as any).services.segmentationService
          .getSegmentations()
          .filter(mask => mask.segments[1]?.cachedStats?.namedStats?.count?.value > 0).length
    );
  await expect.poll(measuredLesions, { timeout: 20000 }).toBe(1);
  await rightPanelPageObject.tmtvPanel.addSegmentationButton.click();
  await viewport.normalizedClickAt([{ x: 0.5, y: 0.5 }]);
  await expect.poll(measuredLesions, { timeout: 20000 }).toBe(2);

  const downloadPromise = page.waitForEvent('download');
  await rightPanelPageObject.tmtvPanel.exportTmtvCsvReport();
  const download = await downloadPromise;

  expect(download.suggestedFilename(), 'Not the correct file name for the TMTV CSV report.').toBe(
    '202009231_tmtv.csv'
  );

  const tmtvCSVReportContent: string = await downloadAsString(download);

  const expectedHeaders =
    'PatientID,PatientName,SeriesInstanceUID,StudyDate,StudyInstanceUID,center,count,id,kurtosis,label,lesionGlycolysis,max,maxLPS,mean,median,min,minLPS,peakLPS,peakValue,skewness,stdDev,volume';

  const [header, lesionA, lesionB, ...summary] = tmtvCSVReportContent.split('\n');
  const fields = header.split(',');
  const tmtvCSVReportHeaders = [...fields].sort().join(',');
  const value = (row: string, field: string) => row.split(',')[fields.indexOf(field)];
  expect(value(lesionA, 'id')).not.toBe(value(lesionB, 'id'));
  const volume = Number(value(lesionA, 'volume'));
  const glycolysis = Number(value(lesionA, 'lesionGlycolysis'));
  expect(volume).toBeGreaterThan(5);
  expect(volume).toBeLessThan(8);
  expect(glycolysis).toBeCloseTo(Number(value(lesionA, 'mean')) * volume, 5);
  expect(Number(value(lesionB, 'volume'))).toBeCloseTo(volume, 5);
  expect(Number(value(lesionB, 'lesionGlycolysis'))).toBeCloseTo(glycolysis, 5);
  const tmtv = summary.find(line => line.startsWith('Total Metabolic Tumor Volume,')).split(',');
  const tlg = summary.find(line => line.startsWith('Total Lesion Glycolysis,')).split(',');
  expect(tmtv.slice(-2)).toEqual(['unit', 'mL']);
  expect(tlg.slice(-2)).toEqual(['unit', 'SUV·mL']);
  expect(Number(tmtv[2])).toBeCloseTo(volume, 5);
  expect(Number(tlg[2])).toBeCloseTo(glycolysis, 5);

  expect(
    tmtvCSVReportHeaders,
    'Expected the file to start with specific column/value headers'
  ).toBe(expectedHeaders);

  expect(tmtvCSVReportContent, 'Expected the patient name to be present').toContain(
    'Water Phantom'
  );
  expect(tmtvCSVReportContent).toContain('Patient ID,202009231');
  expect(tmtvCSVReportContent).toContain('Study Date,20200923');
  expect(tmtvCSVReportContent, 'Expected no objects to be output.').not.toContain(
    '[object Object]'
  );
});
