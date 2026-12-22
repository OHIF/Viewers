import { utils } from '@ohif/core';

const { downloadCsv, csvRow } = utils;

type ReportStat = { name?: string; label?: string; unit?: string | null; value?: unknown };
type ReportSegment = {
  segmentIndex?: number;
  label?: string;
  locked?: boolean;
  cachedStats?: { namedStats?: Record<string, ReportStat>; dimensionGroupNumber?: number };
};
type ReportSegmentation = {
  segmentationId?: string;
  label?: string;
  activeSegmentIndex?: number;
  segments?: Record<string, ReportSegment>;
};

export function generateSegmentationCSVReport(
  segmentationData: ReportSegmentation,
  info: {
    reference: {
      SeriesNumber: number | string;
      SeriesInstanceUID: string;
      StudyInstanceUID: string;
      SeriesDate: string;
      SeriesTime: string;
      SeriesDescription: string;
    };
  }
) {
  // Initialize the rows for our CSV
  const csvRows = [];

  // Add segmentation-level information
  csvRows.push(['Segmentation ID', segmentationData.segmentationId || '']);
  csvRows.push(['Segmentation Label', segmentationData.label || '']);

  csvRows.push([]);

  const additionalInfo = info.reference;
  // Add reference information
  const referenceKeys = [
    ['Series Number', additionalInfo.SeriesNumber],
    ['Series Instance UID', additionalInfo.SeriesInstanceUID],
    ['Study Instance UID', additionalInfo.StudyInstanceUID],
    ['Series Date', additionalInfo.SeriesDate],
    ['Series Time', additionalInfo.SeriesTime],
    ['Series Description', additionalInfo.SeriesDescription],
  ];

  referenceKeys.forEach(([key, value]) => {
    if (value) {
      csvRows.push([`reference ${key}`, value]);
    }
  });

  // Add a blank row for separation
  csvRows.push([]);

  csvRows.push(['Segments Statistics']);

  // Add segment information in columns
  if (segmentationData.segments) {
    // First row: Segment headers
    const segmentHeaderRow = ['Label'];
    for (const segmentId in segmentationData.segments) {
      const segment = segmentationData.segments[segmentId];
      segmentHeaderRow.push(`${segment.label || ''}`);
    }
    csvRows.push(segmentHeaderRow);

    // Add segment properties
    csvRows.push([
      'Segment Index',
      ...Object.values(segmentationData.segments).map(s => s.segmentIndex || ''),
    ]);
    csvRows.push([
      'Locked',
      ...Object.values(segmentationData.segments).map(s => (s.locked ? 'Yes' : 'No')),
    ]);
    csvRows.push([
      'Active',
      ...Object.values(segmentationData.segments).map(s =>
        s.segmentIndex === segmentationData.activeSegmentIndex ? 'Yes' : 'No'
      ),
    ]);
    // A 4D series: the dimension group each segment's statistics describe.
    if (Object.values(segmentationData.segments).some(s => s.cachedStats?.dimensionGroupNumber)) {
      csvRows.push([
        'Dimension Group',
        ...Object.values(segmentationData.segments).map(
          s => s.cachedStats?.dimensionGroupNumber ?? ''
        ),
      ]);
    }

    // Add segment statistics
    // First, collect all unique statistics across all segments
    const allStats = new Set<string>();
    for (const segment of Object.values(segmentationData.segments)) {
      if (segment.cachedStats && segment.cachedStats.namedStats) {
        for (const statKey in segment.cachedStats.namedStats) {
          const stat = segment.cachedStats.namedStats[statKey];
          const statLabel = stat.label || stat.name;
          const statUnit = stat.unit ? ` (${stat.unit})` : '';
          allStats.add(`${statLabel}${statUnit}`);
        }
      }
    }

    // Then create a row for each statistic
    for (const statName of allStats) {
      const statRow: unknown[] = [statName];

      for (const segment of Object.values(segmentationData.segments)) {
        let statValue: unknown = '';

        if (segment.cachedStats && segment.cachedStats.namedStats) {
          for (const statKey in segment.cachedStats.namedStats) {
            const stat = segment.cachedStats.namedStats[statKey];
            const currentStatName = `${stat.label || stat.name}${stat.unit ? ` (${stat.unit})` : ''}`;

            if (currentStatName === statName) {
              statValue = stat.value !== undefined ? stat.value : '';
              break;
            }
          }
        }

        statRow.push(statValue);
      }

      csvRows.push(statRow);
    }
  }

  // Convert to CSV string: each row ends with a line break, and each cell is
  // escaped (`csvRow`) so that a comma, a quote, a line break or a formula in
  // a label stays in its cell, as text.
  const csvString = csvRows.map(row => `${csvRow(row)}\n`).join('');

  downloadCsv(csvString, {
    filename: `${segmentationData.label || 'Segmentation'}_Report_${new Date().toISOString().split('T')[0]}.csv`,
  });
}
