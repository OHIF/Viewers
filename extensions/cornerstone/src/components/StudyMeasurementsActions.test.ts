/**
 * The CSV button of a study in the measurement panel exports the rows that the panel lists for that
 * study. The panel, its groups, the button and the command are the real ones; ui-next is replaced
 * by plain elements, and the services by the measurements below.
 */
import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  addTool,
  annotation,
  SegmentBidirectionalTool,
  type Types as cstTypes,
} from '@cornerstonejs/tools';
import { useSystem, utils } from '@ohif/core';

const mockRow = (uid: string, collectionId: string, extra = {}) => ({
  uid,
  source: { uid: 'cornerstone', name: 'Cornerstone3DTools', version: '0.1' },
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
  mockRow('edited length', 'unrelated', { source: { uid: 'other', name: 'Other', version: '1' } }),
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
const mockNotify = jest.fn();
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
    uiNotificationService: { show: options => mockNotify(options) },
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
import { getOutdatedMark, markOutdated, settleOutdated } from '../utils/outdatedBidirectionals';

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

  it('is no file, but a notice, while the segment of a listed row changed since', () => {
    const download = utils.downloadCSVReport as jest.Mock;
    const onSection = jest.fn();
    const exportRows = (...collectionIds: string[]) => {
      download.mockClear();
      mockNotify.mockClear();
      const items = mockMeasurements.filter(row => collectionIds.includes(row.collectionId));
      const { unmount } = render(
        createElement(
          'div',
          { onClick: onSection },
          createElement(StudyMeasurementsActions, {
            items,
            StudyInstanceUID: 'study',
            actions: undefined,
            measurementFilter: undefined,
          })
        )
      );
      fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
      unmount();
      return [download.mock.calls.length, mockNotify.mock.calls.map(([{ title }]) => title)];
    };
    addTool(SegmentBidirectionalTool);
    annotation.state.addAnnotation({
      annotationUID: 'edited length',
      metadata: { toolName: 'SegmentBidirectional', FrameOfReferenceUID: 'FOR' },
      data: {
        handles: { points: [[0, 0, 0]] },
        cachedStats: { 'imageId:a': { length: 16, width: 8, unit: 'mm' } },
      },
    } as cstTypes.Annotation);
    const line = annotation.state.getAnnotation('edited length');
    expect(exportRows('loaded-report')).toEqual([1, []]);

    markOutdated([line]);
    expect(exportRows('loaded-report')).toEqual([0, ['Export unavailable']]);
    // Each click gets an answer, and other rows still have their file.
    expect(mockNotify.mock.lastCall?.[0] ?? {}).toMatchObject({ allowDuplicates: true });
    expect(exportRows('default')).toEqual([1, []]);
    // So has the row of another provider with the same UID, unless the line is selected with it.
    expect(exportRows('unrelated')).toEqual([1, []]);
    expect(exportRows('unrelated', 'loaded-report')).toEqual([0, ['Export unavailable']]);

    settleOutdated(line, getOutdatedMark(line), true);
    expect(exportRows('loaded-report')).toEqual([1, []]);
    // The buttons are in the title of the section, which folds on a click.
    expect(onSection).not.toHaveBeenCalled();
    annotation.state.removeAllAnnotations();
  });
});
