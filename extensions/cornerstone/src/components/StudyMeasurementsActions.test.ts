/**
 * The CSV button of a study in the measurement panel exports the rows that the panel lists for that
 * study. The panel, its groups, the button and the command are the real ones; ui-next is replaced
 * by plain elements, and the services by the measurements below.
 */
import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { useSystem, utils } from '@ohif/core';

const mockRow = (uid: string, collectionId: string, extra = {}) => ({
  uid,
  source: { uid: 'cornerstone' },
  collectionId,
  label: uid,
  referenceStudyUID: 'study',
  isVisible: true,
  ...extra,
});
/** An arrow: the panel lists it in a table of its own, "Additional Findings". */
const mockArrow = { type: 'value_type::point', referencedImageId: 'image' };

/** A read-only report, a loaded report, and drawings in two studies. */
const mockMeasurements = [
  mockRow('stored length', 'report', { isReadOnly: true }),
  mockRow('stored arrow', 'report', { isReadOnly: true, ...mockArrow }),
  mockRow('edited length', 'loaded-report'),
  mockRow('hidden arrow', 'loaded-report', { isVisible: false, ...mockArrow }),
  mockRow('drawing', 'default'),
  mockRow('drawing in another study', 'default', { referenceStudyUID: 'another study' }),
  // Another provider can use the same name for a measurement outside these groups.
  mockRow('edited length', 'unrelated', { source: { uid: 'other' } }),
];
type Row = (typeof mockMeasurements)[number];

jest.mock('@ohif/ui-next', () => {
  const plain = ({ children }) => children ?? null;
  const MeasurementTable = Object.assign(plain, { Header: plain, Body: () => null });
  return {
    Accordion: plain,
    AccordionContent: plain,
    AccordionItem: plain,
    AccordionTrigger: plain,
    MeasurementTable,
    Icons: { Add: () => null, Delete: () => null, Download: () => null },
    Button: ({ onClick, children }) =>
      jest.requireActual('react').createElement('button', { onClick }, children),
  };
});
jest.mock('@ohif/extension-default', () => ({}));
jest.mock('../initCornerstoneTools', () => ({ toolNames: {} }));
jest.mock('@ohif/core', () => {
  const services = {
    measurementService: {
      EVENTS: {},
      subscribe: () => ({ unsubscribe: () => undefined }),
      getMeasurements: (filter = () => true) => mockMeasurements.filter(filter),
    },
    displaySetService: {
      EVENTS: {},
      subscribe: () => ({ unsubscribe: () => undefined }),
      getDisplaySetByUID: () => undefined,
    },
  };
  const system = {
    servicesManager: { services },
    commandsManager: {
      run: jest.fn(),
      runCommand: jest.fn((name: string, options) => mockCommands()[name](options)),
    },
  };
  return {
    useSystem: () => system,
    useActiveViewportDisplaySets: () => [{ StudyInstanceUID: 'study' }],
    DicomMetadataStore: { getStudy: () => undefined },
    utils: {
      MeasurementFilters: jest.requireActual(
        '../../../../platform/core/src/utils/measurementFilters'
      ),
      downloadCSVReport: jest.fn(),
    },
  };
});

import measurementsCommands from '../commands/measurements';
import PanelMeasurement from '../panels/PanelMeasurement';
import MeasurementsOrAdditionalFindings from './MeasurementsOrAdditionalFindings';
import StudyMeasurements from './StudyMeasurements';
import StudyMeasurementsActions from './StudyMeasurementsActions';

const mockCommands = () =>
  measurementsCommands(useSystem() as unknown as Parameters<typeof measurementsCommands>[0])
    .actions as unknown as Record<string, (options: unknown) => void>;

/** A study has the buttons beside its title and, as in the tracking panel, above its tables. */
const studies = createElement(
  StudyMeasurements,
  {},
  createElement(MeasurementsOrAdditionalFindings, { customHeader: StudyMeasurementsActions })
);

it('limits Save and Delete to the listed rows when a custom panel supplies no filter', () => {
  const items = mockMeasurements.filter(row => row.collectionId === 'loaded-report');
  const { commandsManager } = useSystem();
  const save = commandsManager.run as jest.Mock;
  const remove = commandsManager.runCommand as jest.Mock;
  remove.mockImplementationOnce(() => undefined);
  render(
    createElement(StudyMeasurementsActions, {
      items,
      StudyInstanceUID: 'study',
      actions: undefined,
      measurementFilter: undefined,
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  for (const command of [save, remove]) {
    const { measurementFilter } = command.mock.lastCall[1];
    expect(mockMeasurements.filter(measurementFilter)).toEqual(items);
  }
});

describe('the CSV of a study in the measurement panel', () => {
  it.each([
    [
      'a loaded report, including its hidden finding',
      'loaded-report',
      [['edited length', 'hidden arrow']],
    ],
    ['a stored report under review', 'report', [['stored length', 'stored arrow']]],
    ['the drawings of each study', 'default', [['drawing'], ['drawing in another study']]],
  ])('has %s, and nothing else', (_name, collectionId, expected) => {
    const measurementFilter = (row: Row) => row.collectionId === collectionId;
    render(createElement(PanelMeasurement, { measurementFilter }, studies));

    const files = screen.getAllByRole('button', { name: 'CSV' }).map(button => {
      (utils.downloadCSVReport as jest.Mock).mockClear();
      fireEvent.click(button);
      const [[rows]] = (utils.downloadCSVReport as jest.Mock).mock.calls;
      return rows.map(({ uid }: Row) => uid);
    });
    expect(files).toEqual(expected.flatMap(rows => [rows, rows]));
  });
});
