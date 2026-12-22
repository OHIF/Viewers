import { reportFindingMeasurement } from './reportFindingMeasurement';

/** A working copy of the report `sr`, with the DICOM identity of that report. */
const copy = {
  provenance: {
    displaySetInstanceUID: 'sr',
    StudyInstanceUID: 'study',
    SeriesInstanceUID: 'sr-series',
    SOPInstanceUID: 'sr-sop',
  },
};

const services = {
  displaySetService: {
    getDisplaySetByUID: id => ({
      displaySetInstanceUID: id,
      SeriesInstanceUID: id + '-series',
      StudyInstanceUID: 'study',
    }),
  },
  segmentationService: {
    getWorkingCopy: id => (id === 'copy' ? copy : undefined),
  },
} as unknown as AppTypes.Services;

it('shows the reported precision and the reason an unplaced finding cannot be drawn', () => {
  const data = {
    status: 'pending',
    reason: 'Images unavailable',
    reportedValues: [{ name: 'Length', values: ['3.400'] }],
    labels: [{ label: 'Length', value: '3.400 mm' }],
    TrackingUniqueIdentifier: '1.2.3',
  };
  const row = reportFindingMeasurement({ collectionId: 'copy', data, metadata: {} }, services);
  expect(row).toMatchObject({
    displaySetInstanceUID: undefined,
    referenceSeriesUID: undefined,
    referenceStudyUID: 'study',
    status: data.status,
    reason: data.reason,
    reportedValues: data.reportedValues,
    TrackingUniqueIdentifier: '1.2.3',
    displayText: { primary: ['Length 3.400 mm'], secondary: ['Images unavailable'] },
  });
});

it('keeps an unplaced finding of a copy in the study of its own report', () => {
  const project = (collectionId: string, rows: Record<string, unknown>) =>
    reportFindingMeasurement({ collectionId, data: { status: 'pending' }, metadata: {} }, {
      ...services,
      displaySetService: { getDisplaySetByUID: id => rows[id] },
    } as unknown as AppTypes.Services).referenceStudyUID;
  const other = { displaySetInstanceUID: 'sr', StudyInstanceUID: 'study-2', SOPInstanceUID: 'x' };

  // The catalog no longer holds the copy's report, or holds another report under its id.
  expect(project('copy', {})).toBe('study');
  expect(project('copy', { sr: other })).toBe('study');
  // A finding of the report itself is in the study of the row that loaded it.
  expect(project('sr', { sr: other })).toBe('study-2');
});

it('groups a placed report graphic with its source', () => {
  const row = reportFindingMeasurement(
    {
      collectionId: 'sr',
      data: { status: 'shown' },
      metadata: { displaySetId: 'ct' },
    },
    services
  );
  expect(row.displaySetInstanceUID).toBe('ct');
  expect(row.referenceSeriesUID).toBe('ct-series');
});

it('projects label edits and clears without changing reported values or a second stored comment', () => {
  const labels = [
    { label: 'Length', value: '3.400 mm' },
    { label: 'Original', value: '' },
    { label: 'Additional comment', value: '' },
  ];
  const project = label =>
    reportFindingMeasurement(
      {
        collectionId: 'copy',
        data: { label, labels },
        metadata: {},
      },
      services
    );
  expect(project('Lesion').displayText.primary).toEqual([
    'Length 3.400 mm',
    'Lesion',
    'Additional comment',
  ]);
  expect(project('').displayText.primary).toEqual(['Length 3.400 mm', 'Additional comment']);
  expect(labels[1].label).toBe('Original');
});
