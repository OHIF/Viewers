import { createElement } from 'react';
import { render } from '@testing-library/react';
import { useViewportGrid } from '@ohif/ui-next';
import PanelMeasurementTableTracking from './PanelMeasurementTableTracking';

const mockDrawing = {
  collectionId: 'default',
  referenceStudyUID: 'study',
  referenceSeriesUID: 'ct',
};
const mockRows = [
  { uid: 'tracked drawing', ...mockDrawing },
  { uid: 'untracked drawing', ...mockDrawing, referenceSeriesUID: 'mr' },
  { uid: 'loaded finding', collectionId: 'copy' },
  { uid: 'stored finding', collectionId: 'sr', isReadOnly: true },
];
let mockContext: { trackedStudy: string; trackedSeries: string[] };

/** A titled list of rows, in place of a table. SRReopen.spec.ts shows the real panel. */
const mockTable = (title: string, rows: React.ReactNode) =>
  createElement('section', { key: title, title }, rows);
const mockRow = (text: string) => createElement('p', { key: text }, text);
const mockList = (title: string, filter: (row: unknown) => boolean) =>
  mockTable(
    title,
    mockRows.filter(filter).map(row => mockRow(row.uid))
  );

jest.mock('../getContextModule', () => ({
  useTrackedMeasurements: () => [{ context: mockContext }, jest.fn()],
}));
jest.mock('@ohif/ui-next', () => {
  const MeasurementTable = ({ title, children }) => mockTable(title, children);
  MeasurementTable.Row = ({ item, index }) => mockRow(`${index + 1} ${item.uid}`);
  return { MeasurementTable, ScrollArea: ({ children }) => children, useViewportGrid: jest.fn() };
});
jest.mock('@ohif/extension-cornerstone', () => ({
  useMeasurements: ({ measurementFilter }) => mockRows.filter(measurementFilter),
  StudyMeasurements: ({ items, children }) => [
    mockTable(
      'Listed',
      items.map(row => mockRow(row.uid))
    ),
    children,
  ],
  AccordionGroup: { Trigger: () => null },
  MeasurementsOrAdditionalFindings: ({ measurementFilter, actions }) =>
    mockList('Saved and deleted', row => measurementFilter(row) && actions.editableFilter(row)),
}));
jest.mock('@ohif/core', () => {
  const copy = {
    kind: 'annotation',
    collectionId: 'copy',
    provenance: { StudyInstanceUID: 'study', SeriesInstanceUID: 'series', SOPInstanceUID: 'sop' },
  };
  const services = {
    segmentationService: { getWorkingCopy: id => (id === 'copy' ? copy : undefined) },
    displaySetService: { getDisplaySetByUID: id => ({ isImagingMeasurementReport: id === 'sr' }) },
    viewportGridService: { getCollectionShares: () => [] },
  };
  return { useSystem: () => ({ servicesManager: { services }, commandsManager: {} }) };
});

const tracked = { trackedStudy: 'study', trackedSeries: ['ct'] };
const untracked = { trackedStudy: '', trackedSeries: [] };
const editing = { drawTo: 'copy', collections: { default: 'edit', copy: 'edit', sr: 'hide' } };
const reviewing = { editing: false, collections: { sr: 'view' } };

it.each([
  [
    'lists a tracked drawing below a loaded report, which saves and deletes only its own findings',
    editing,
    tracked,
    {
      Listed: ['loaded finding'],
      'Saved and deleted': ['loaded finding'],
      'Measurements not in this report': ['2 tracked drawing'],
    },
  ],
  [
    'does not list an untracked drawing with a loaded report',
    editing,
    untracked,
    { Listed: ['loaded finding'], 'Saved and deleted': ['loaded finding'] },
  ],
  [
    'lists only the stored findings in a review, with nothing to save or delete',
    reviewing,
    tracked,
    { Listed: ['stored finding'], 'Saved and deleted': [] },
  ],
])('%s', (_name, display, context, expected) => {
  mockContext = context;
  const assignment = { source: 'images', opened: 'sr', display };
  (useViewportGrid as jest.Mock).mockReturnValue([
    { activeViewportId: 'pane', viewports: new Map([['pane', { assignment }]]) },
  ]);
  const { container } = render(createElement(PanelMeasurementTableTracking, {}));
  const shown = [...container.querySelectorAll('section')].map(section => [
    section.title,
    [...section.children].map(row => row.textContent),
  ]);
  expect(Object.fromEntries(shown)).toEqual(expected);
});
