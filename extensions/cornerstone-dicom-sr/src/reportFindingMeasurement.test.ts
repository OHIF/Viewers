import { reportFindingMeasurement } from './reportFindingMeasurement';

const services = {
  displaySetService: {
    getDisplaySetByUID: id => ({
      displaySetInstanceUID: id,
      SeriesInstanceUID: id + '-series',
      StudyInstanceUID: 'study',
    }),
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
  const metadata = { sourceStudyInstanceUID: 'study' };
  const row = reportFindingMeasurement({ data, metadata }, services);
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

it('keeps an unplaced finding in the study of its report, whatever the catalog holds', () => {
  const metadata = { displaySetId: 'gone', sourceStudyInstanceUID: 'study' };
  const row = reportFindingMeasurement({ data: { status: 'pending' }, metadata }, {
    displaySetService: { getDisplaySetByUID: () => undefined },
  } as unknown as AppTypes.Services);
  expect(row.referenceStudyUID).toBe('study');
  expect(row.displaySetInstanceUID).toBeUndefined();
});

it('groups a placed report graphic with its source', () => {
  const row = reportFindingMeasurement(
    { data: { status: 'shown' }, metadata: { displaySetId: 'ct' } },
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
    reportFindingMeasurement({ data: { label, labels }, metadata: {} }, services);
  expect(project('Lesion').displayText.primary).toEqual([
    'Length 3.400 mm',
    'Lesion',
    'Additional comment',
  ]);
  expect(project('').displayText.primary).toEqual(['Length 3.400 mm', 'Additional comment']);
  expect(labels[1].label).toBe('Original');
});
