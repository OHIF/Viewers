/**
 * Save and Delete of a measurement panel that lists reports and drawings together. Both actions,
 * their question and the measurement service are the real ones; the dialog for the series, the
 * store and the commands of the SR extension are stand-ins.
 */
import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MeasurementService } from '@ohif/core';

import PROMPT_RESPONSES from './_shared/PROMPT_RESPONSES';

const mockSeriesDialog = jest.fn();
jest.mock('../Panels', () => ({
  createReportDialogPrompt: options => mockSeriesDialog(options),
}));
jest.mock('../Actions/createReportAsync', () => ({
  __esModule: true,
  default: async ({ getReport }) => ((await getReport()) ? ['created'] : undefined),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: key => key }) }));
jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: key => key } }));
jest.mock('@ohif/ui-next', () => ({
  Button: ({ onClick, children }) =>
    jest.requireActual('react').createElement('button', { onClick }, children),
}));

import clearMeasurements from './clearMeasurements';
import promptSaveReport from './promptSaveReport';

type Row = {
  uid: string;
  collectionId: string;
  predecessorImageId?: string;
  isReadOnly?: boolean;
  isLocked?: boolean;
  study?: string;
};

const FINDINGS: Row[] = [
  { uid: 'baseline 1', collectionId: 'baseline' },
  { uid: 'follow-up 1', collectionId: 'follow-up' },
  { uid: 'follow-up 2', collectionId: 'follow-up' },
];
const SAVED_WITH_FOLLOW_UP = {
  uid: 'saved with follow-up',
  collectionId: 'default',
  predecessorImageId: 'follow-up, version 1',
};
const DRAWING = { uid: 'drawing', collectionId: 'default' };
/** Delete keeps these: the finding of a report that is only open, and a locked drawing. */
const STORED = { uid: 'stored', collectionId: 'open report', isReadOnly: true };
const LOCKED = { uid: 'locked', collectionId: 'default', isLocked: true };

const BASELINE = 'Baseline (S: 3001 I: 1)';
const FOLLOW_UP = 'Follow-up (S: 3001 I: 2)';
const OTHER = 'Other measurements';

function setup(rows: Row[], { loaded = ['baseline', 'follow-up'], unsaved = [] as string[] } = {}) {
  let stored = rows;
  const measurementService = new MeasurementService();
  const source = measurementService.createSource('test', '1');
  measurementService.addMapping(source, 'Length', ({ annotation }) => ({
    referenceStudyUID: (annotation as Row).study ?? 'study',
  }));
  measurementService.connectSource(source, {
    getAnnotations: () => stored,
    getAnnotation: uid => stored.find(row => row.uid === uid),
    describe: row => ({
      annotationType: 'Length',
      isLocked: false,
      isReadOnly: false,
      isVisible: true,
      isSelected: false,
      ...(row as Row),
    }),
    remove(uids) {
      const removed = stored.filter(
        row => uids.includes(row.uid) && !row.isReadOnly && !row.isLocked
      );
      stored = stored.filter(row => !removed.includes(row));
      return removed.map(row => row.uid);
    },
    update: jest.fn(),
    setLocked: jest.fn(),
    setVisible: jest.fn(),
    setSelected: jest.fn(),
    unload: jest.fn(),
    subscribe: () => () => undefined,
  });

  // The archive has version 1 of each report. A save of a report stores the next one.
  const versions = { baseline: 1, 'follow-up': 1 };
  const versionOf = (id: string) => `${id}, version ${versions[id]}`;
  const reports = {
    baseline: { label: 'Baseline', SeriesNumber: 3001, instance: { InstanceNumber: 1 } },
    'follow-up': { label: 'Follow-up', SeriesNumber: 3001, instance: { InstanceNumber: 2 } },
  };
  const runCommand = jest.fn((name: string, options): unknown => {
    if (name === 'saveStructuredReport') {
      versions[options.displaySetInstanceUID] += 1;
      return { receipt: {} };
    }
    return name === 'storeMeasurements' ? {} : true;
  });
  const answers: (string | undefined)[] = [];
  const questions: { title: string; options: string[] }[] = [];
  const servicesManager = {
    services: {
      measurementService,
      structuredReportService: {
        getUnlockedReport: id => (loaded.includes(id) ? reports[id] : undefined),
        getPredecessorImageId: versionOf,
        hasUnsavedChanges: id => unsaved.includes(id),
      },
      displaySetService: { getDisplaySetByUID: () => ({ predecessorImageId: 'new version' }) },
      uiDialogService: {
        hide: jest.fn(),
        // The reader presses the button with the next answer, or closes the dialog.
        show({ id, title, content, contentProps, onClose }) {
          const hide = () => onClose(id);
          const { unmount } = render(createElement(content, { ...contentProps, hide }));
          const buttons = screen.getAllByRole('button');
          questions.push({ title, options: buttons.map(button => button.textContent) });
          const answer = answers.shift();
          if (answer) {
            fireEvent.click(buttons.find(button => button.textContent.startsWith(answer)));
          } else {
            hide();
          }
          unmount();
        },
      },
    },
  };
  mockSeriesDialog.mockReset().mockResolvedValue({
    action: PROMPT_RESPONSES.CREATE_REPORT,
    dataSourceName: 'dicomweb',
    series: null,
  });

  const system = { servicesManager, commandsManager: { runCommand }, extensionManager: {} } as any;
  const measurementFilter = row => row.referenceStudyUID === 'study';
  return {
    answers,
    loaded,
    questions,
    runCommand,
    save: () => promptSaveReport(system, { measurementFilter }, { data: {} }),
    remove: () => clearMeasurements(system, measurementFilter),
    left: () => stored.map(row => row.uid),
  };
}

const uidsOf = (rows: { uid: string }[]) => rows.map(row => row.uid);

describe('Save, with several loaded reports', () => {
  const rows = [...FINDINGS, SAVED_WITH_FOLLOW_UP, DRAWING, STORED];

  it.each([
    [BASELINE, 'saveStructuredReport', 'baseline', [], ['baseline 1']],
    [
      FOLLOW_UP,
      'saveStructuredReport',
      'follow-up',
      ['saved with follow-up'],
      ['follow-up 1', 'follow-up 2', 'saved with follow-up'],
    ],
    [OTHER, 'storeMeasurements', undefined, ['drawing'], ['drawing']],
  ])('writes and confirms only %s', async (answer, command, reportId, drawings, saved) => {
    const { answers, questions, runCommand, save } = setup(rows);
    answers.push(answer);

    const result = await save();

    expect(questions).toEqual([
      {
        title: 'MeasurementTable:What do you want to save?',
        options: [BASELINE, FOLLOW_UP, OTHER],
      },
    ]);
    // The series of the report itself is offered, and no series for a new drawing.
    expect(mockSeriesDialog.mock.calls[0][0].predecessorImageId).toBe(
      reportId && `${reportId}, version 1`
    );
    const [[name, options], ...others] = runCommand.mock.calls;
    expect([name, options.displaySetInstanceUID]).toEqual([command, reportId]);
    expect(uidsOf(options.measurementData)).toEqual(drawings);
    expect(result.savedMeasurementUIDs).toEqual(saved);
    // The drawings name the new version; the other ones keep what they had.
    expect(others.map(([other, { measurements }]) => [other, uidsOf(measurements)])).toEqual(
      drawings.length ? [['recordMeasurementsPredecessor', drawings]] : []
    );
  });

  it('shows which of them have unsaved changes', async () => {
    const { questions, save } = setup(FINDINGS, { unsaved: ['follow-up'] });
    await save();
    expect(questions[0].options).toEqual([BASELINE, `${FOLLOW_UP}Unsaved changes`]);
  });

  it('saves nothing when the reader closes the question', async () => {
    const { runCommand, save } = setup(rows);
    const result = await save();
    expect(result).toMatchObject({
      userResponse: PROMPT_RESPONSES.CANCEL,
      savedMeasurementUIDs: [],
    });
    expect(mockSeriesDialog).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('leaves out a report that loads while the reader chooses the series', async () => {
    const { loaded, questions, runCommand, save } = setup([...FINDINGS, DRAWING], {
      loaded: ['baseline'],
    });
    mockSeriesDialog.mockImplementationOnce(async () => {
      loaded.push('follow-up');
      return { action: PROMPT_RESPONSES.CREATE_REPORT, dataSourceName: 'dicomweb', series: null };
    });

    const result = await save();

    expect(questions).toEqual([]);
    expect(uidsOf(runCommand.mock.calls[0][1].measurementData)).toEqual(['drawing']);
    expect(result.savedMeasurementUIDs).toEqual(['baseline 1', 'drawing']);
  });
});

describe('Delete', () => {
  const DELETE_REPORT = 'deleteStructuredReport';

  it('deletes drawings at once', async () => {
    const { left, questions, remove, runCommand } = setup([
      DRAWING,
      SAVED_WITH_FOLLOW_UP,
      STORED,
      LOCKED,
    ]);
    const done = remove();
    expect(left()).toEqual(['stored', 'locked']);
    await done;
    expect(questions).toEqual([]);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('deletes a loaded report through its own command, and no finding one by one', async () => {
    const { left, questions, remove, runCommand } = setup([
      FINDINGS[1],
      FINDINGS[2],
      STORED,
      LOCKED,
    ]);
    await remove();
    expect(questions).toEqual([]);
    expect(runCommand.mock.calls).toEqual([
      [DELETE_REPORT, { displaySetInstanceUID: 'follow-up' }, 'CORNERSTONE_STRUCTURED_REPORT'],
    ]);
    expect(left()).toEqual(['follow-up 1', 'follow-up 2', 'stored', 'locked']);
  });

  it.each([
    ['only the report', FOLLOW_UP, 'follow-up', []],
    ['only the drawings', OTHER, undefined, ['drawing']],
    ['nothing when the reader closes the question', undefined, undefined, []],
  ])('asks what to delete when there is more than one, and deletes %s', async (_, ...expected) => {
    const [answer, reportId, removed] = expected;
    const { answers, left, questions, remove, runCommand } = setup([...FINDINGS, DRAWING]);
    answers.push(answer);

    await remove();

    expect(questions).toEqual([
      {
        title: 'MeasurementTable:What do you want to delete?',
        options: [BASELINE, FOLLOW_UP, OTHER],
      },
    ]);
    expect(runCommand.mock.calls.map(([, options]) => options.displaySetInstanceUID)).toEqual(
      reportId ? [reportId] : []
    );
    expect(left()).toEqual(uidsOf([...FINDINGS, DRAWING]).filter(uid => !removed.includes(uid)));
  });

  it('keeps measurements that arrive while the reader chooses what to delete', async () => {
    const rows = [FINDINGS[0], DRAWING];
    const { answers, left, remove } = setup(rows);
    answers.push(OTHER);

    const deleting = remove();
    rows.push(FINDINGS[1]);
    await deleting;

    expect(left()).toEqual(['baseline 1', 'follow-up 1']);
  });

  it('edits only the selected part of a report', async () => {
    const { left, questions, remove, runCommand } = setup([
      FINDINGS[1],
      { ...FINDINGS[2], study: 'another study' },
      DRAWING,
    ]);
    await remove();
    expect(questions).toEqual([]);
    expect(runCommand).not.toHaveBeenCalled();
    expect(left()).toEqual(['follow-up 2']);
  });
});
