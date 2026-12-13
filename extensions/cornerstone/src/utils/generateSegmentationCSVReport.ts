import { utils } from '@ohif/core';

const { downloadCsv } = utils;

function getStatistics(cachedStats?: Record<string, unknown>) {
  const values = new Map<string, unknown>();
  const stats = cachedStats?.namedStats;
  if (stats && typeof stats === 'object') {
    for (const stat of Object.values(stats)) {
      if (!stat || typeof stat !== 'object') continue;
      const label = stat.label || stat.name;
      if (!label) continue;
      const name = stat.unit ? `${label} (${stat.unit})` : label;
      if (!values.has(name)) values.set(name, stat.value);
    }
  }
  return values;
}

export function generateSegmentationCSVReport(
  segmentationData: {
    segmentationId?: string;
    label?: string;
    activeSegmentIndex?: number;
    segments?: Record<
      number,
      {
        segmentIndex: number;
        label?: string;
        locked?: boolean;
        cachedStats?: Record<string, unknown>;
      }
    >;
  },
  info: {
    reference: {
      SeriesNumber: string | number;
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

    // Add segment statistics
    // First, collect all unique statistics across all segments
    const statistics = Object.values(segmentationData.segments).map(segment =>
      getStatistics(segment.cachedStats)
    );
    const names = new Set(statistics.flatMap(values => [...values.keys()]));
    for (const name of names) {
      csvRows.push([name, ...statistics.map(values => values.get(name) ?? '')]);
    }
  }

  // Convert to CSV string
  let csvString = '';
  for (const row of csvRows) {
    const formattedRow = row.map(cell => {
      // Handle values that need to be quoted (contain commas, quotes, or newlines)
      const cellValue = cell !== undefined && cell !== null ? cell.toString() : '';
      if (cellValue.includes(',') || cellValue.includes('"') || cellValue.includes('\n')) {
        // Escape quotes and wrap in quotes
        return '"' + cellValue.replace(/"/g, '""') + '"';
      }
      return cellValue;
    });
    csvString += formattedRow.join(',') + '\n';
  }

  downloadCsv(csvString, {
    filename: `${segmentationData.label || 'Segmentation'}_Report_${new Date().toISOString().split('T')[0]}.csv`,
  });
}
