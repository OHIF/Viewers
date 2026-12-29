import { downloadCsv } from './downloadBlob';
import { DicomMetadataStore } from '../services/DicomMetadataStore/DicomMetadataStore';
import formatPN from './formatPN';
import { csvRow } from './csv';

/**
 * Report columns vary by measurement tool. Collect the union once, then
 * project every row onto it so even trailing empty cells are present.
 */
export default function downloadCSVReport(measurementData) {
  const columns = new Set();
  const rows = [];
  for (const measurement of measurementData) {
    const { referenceStudyUID, referenceSeriesUID, getReport } = measurement;
    if (!getReport) {
      console.warn('Measurement does not have a getReport function');
      continue;
    }

    const series = DicomMetadataStore.getSeries(referenceStudyUID, referenceSeriesUID);
    const instance = series?.instances?.[0];
    const row = new Map([
      ['Patient ID', instance?.PatientID],
      ['Patient Name', formatPN(instance?.PatientName)],
      ['StudyInstanceUID', referenceStudyUID],
      ['SeriesInstanceUID', referenceSeriesUID],
      ['SOPInstanceUID', measurement.SOPInstanceUID],
      ['Label', measurement.label],
    ]);
    const report = getReport(measurement);
    report.columns.forEach((column, index) => row.set(column, report.values[index]));
    row.forEach((_, column) => columns.add(column));
    rows.push(row);
  }

  if (!rows.length) {
    return;
  }
  const header = [...columns];
  const lines = [csvRow(header), ...rows.map(row => csvRow(header.map(column => row.get(column))))];
  downloadCsv(lines.join('\n'), { filename: 'MeasurementReport.csv' });
}
