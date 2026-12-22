import { utils } from '@ohif/core';
import type { TmtvReport } from './tmtvReport';

const { downloadCsv, csvRow } = utils;

export type ReportRow = { key: string; value: Record<string, unknown> };

/** A value as one CSV cell: a list (a point) as its items, a statistic object as its value. */
function cell(value: unknown): unknown {
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    return Array.from(value as ArrayLike<unknown>).join(' ');
  }
  if (value && typeof value === 'object' && 'value' in value) {
    return cell((value as { value: unknown }).value);
  }
  return value;
}

/**
 * The TMTV report as CSV: a header of the columns of the first segmentation,
 * one row per segmentation, then the patient, the study date and the
 * additional rows containing the native totals and their units. Each cell is
 * escaped (`csvRow`): a comma, a quote, a line break or a formula in a name
 * or a label stays in its cell, as text.
 */
export function buildTMTVReportCSV(
  segReport: Record<string, Record<string, unknown>>,
  additionalReportRows: ReportRow[]
): string {
  const reports = Object.values(segReport);
  const firstReport = reports[0] ?? {};
  const columns = Object.keys(firstReport);
  const csv = [csvRow(columns)];

  for (const segmentation of reports) {
    csv.push(csvRow(columns.map(column => cell(segmentation[column]))));
  }

  csv.push('');
  csv.push('');
  csv.push('');

  csv.push(csvRow(['Patient ID', firstReport.PatientID]));
  csv.push(csvRow(['Study Date', firstReport.StudyDate]));
  csv.push('');
  additionalReportRows.forEach(({ key, value: values }) => {
    const row: unknown[] = [key];
    Object.keys(values).forEach(name => {
      row.push(name);
      row.push(values[name]);
    });
    csv.push(csvRow(row));
  });

  return csv.join('\n');
}

export default function createAndDownloadTMTVReport(
  { rows, tmtv, tlg }: TmtvReport,
  options: { filename?: string } = {}
): void {
  const [first] = Object.values(rows);
  if (!first) {
    return;
  }
  const totals: ReportRow[] = [
    { key: 'Total Metabolic Tumor Volume', value: { tmtv, unit: 'mL' } },
  ];
  if (tlg !== undefined) {
    totals.push({ key: 'Total Lesion Glycolysis', value: { tlg, unit: 'SUV·mL' } });
  }
  downloadCsv(buildTMTVReportCSV(rows, totals), {
    filename: options.filename ?? first.PatientID + '_tmtv.csv',
  });
}
