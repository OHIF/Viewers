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
  { uid: 'loaded finding', collectionId: 'loaded' },
  { uid: 'stored finding', collectionId: 'sr', isReadOnly: true },
];
let mockContext: { trackedStudy: string; trackedSeries: string[] };
const mockRunCommand = jest.fn();
let mockActions: { createSR: (options: object) => void; onDelete: () => void };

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
  MeasurementsOrAdditionalFindings: ({ measurementFilter, actions }) => {
    mockActions = actions;
    return mockList(
      'Saved and deleted',
      row => measurementFilter(row) && actions.editableFilter(row)
    );
  },
}));
jest.mock('@ohif/core', () => {
  const services = {
    structuredReportService: {
      getUnlockedReport: id => (id === 'loaded' ? { StudyInstanceUID: 'study' } : undefined),
    },
    displaySetService: {
      getDisplaySetByUID: id => ({ isImagingMeasurementReport: id === 'sr' || id === 'loaded' }),
    },
    viewportGridService: { getCollectionShares: () => [] },
  };
  const commandsManager = { runCommand: (...args) => mockRunCommand(...args) };
  return { useSystem: () => ({ servicesManager: { services }, commandsManager }) };
});

const tracked = { trackedStudy: 'study', trackedSeries: ['ct'] };
const untracked = { trackedStudy: '', trackedSeries: [] };
/** Load ends the review: nothing is open in the pane, which draws to the report. */
const editing = {
  source: 'images',
  display: { drawTo: 'loaded', collections: { default: 'edit', loaded: 'edit' } },
};
const reviewing = {
  source: 'images',
  opened: 'sr',
  display: { editing: false, collections: { sr: 'view' } },
};
/** The overlay menu adds a report to what the pane shows. */
const adding = {
  source: 'images',
  opened: 'sr',
  display: { collections: { default: 'edit', sr: 'view' } },
};

function renderPanel(assignment: object, context: typeof mockContext) {
  mockContext = context;
  (useViewportGrid as jest.Mock).mockReturnValue([
    { activeViewportId: 'pane', viewports: new Map([['pane', { assignment }]]) },
  ]);
  return render(createElement(PanelMeasurementTableTracking, {}));
}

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
  [
    'lists an added report with the tracked drawings, which are saved and deleted without it',
    adding,
    tracked,
    { Listed: ['tracked drawing', 'stored finding'], 'Saved and deleted': ['tracked drawing'] },
  ],
])('%s', (_name, assignment, context, expected) => {
  const { container } = renderPanel(assignment, context);
  const shown = [...container.querySelectorAll('section')].map(section => [
    section.title,
    [...section.children].map(row => row.textContent),
  ]);
  expect(Object.fromEntries(shown)).toEqual(expected);
});

it('saves and deletes a loaded report through its own commands', () => {
  renderPanel(editing, tracked);
  mockActions.createSR({ StudyInstanceUID: 'study' });
  const [[command, { measurementFilter, ...options }]] = mockRunCommand.mock.calls;
  expect([command, options]).toEqual(['promptSaveReport', { StudyInstanceUID: 'study' }]);
  expect(mockRows.filter(measurementFilter).map(row => row.uid)).toEqual(['loaded finding']);

  mockActions.onDelete();
  expect(mockRunCommand).toHaveBeenLastCalledWith('deleteStructuredReport', {
    displaySetInstanceUID: 'loaded',
  });
});
