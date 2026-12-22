import PROMPT_RESPONSES from './_shared/PROMPT_RESPONSES';

const mockCreateReportDialogPrompt = jest.fn();
const mockCreateReportAsync = jest.fn();

jest.mock('../Panels', () => ({
  createReportDialogPrompt: (...args) => mockCreateReportDialogPrompt(...args),
}));

jest.mock('../Actions/createReportAsync', () => ({
  __esModule: true,
  default: (...args) => mockCreateReportAsync(...args),
}));

import promptSaveReport from './promptSaveReport';

const MEASUREMENTS = [{ uid: 'measurement-1' }, { uid: 'measurement-2' }];

/** The report that the working copy was made from, as its provenance names it. */
const REPORT = {
  StudyInstanceUID: '1.2.3',
  SeriesInstanceUID: '1.2.3.9',
  SOPInstanceUID: '1.2.3.9.1',
};
/** Another report of the same series. */
const OTHER_REPORT = {
  ...REPORT,
  SOPInstanceUID: '1.2.3.9.2',
  predecessorImageId: 'wadors:/other-sr',
};

type Row = Record<string, unknown>;

function setup({
  storedDisplaySet = { predecessorImageId: 'wadors:/stored-sr' },
  catalog = { source: { ...REPORT, predecessorImageId: 'wadors:/source-sr' } },
}: {
  storedDisplaySet?: { predecessorImageId?: string };
  /** The catalog rows by display set id; the copy names `source`. */
  catalog?: Record<string, Row>;
} = {}) {
  const runCommand = jest.fn();
  const rows: Record<string, Row> = { ...catalog, 'created-display-set': storedDisplaySet };
  const servicesManager = {
    services: {
      measurementService: {
        getMeasurements: () => MEASUREMENTS,
        beginSave: jest.fn(() => ({ measurements: MEASUREMENTS, confirm: (): boolean => true })),
      },
      segmentationService: {
        getWorkingCopy: jest.fn(() => ({
          provenance: { sourceId: 'source', displaySetInstanceUID: 'source', ...REPORT },
        })),
      },
      displaySetService: {
        getDisplaySetByUID: jest.fn((id: string) => rows[id]),
        // The one row that holds an instance, as the display set service finds it.
        getDisplaySetForSOPInstanceUID: jest.fn((sop: string, series?: string) => {
          const holders = Object.values(rows).filter(
            row => row.SOPInstanceUID === sop && (!series || row.SeriesInstanceUID === series)
          );
          return holders.length === 1 ? holders[0] : undefined;
        }),
      },
    },
  };

  mockCreateReportDialogPrompt.mockResolvedValue({
    action: PROMPT_RESPONSES.CREATE_REPORT,
    value: 'Measurements',
    dataSourceName: 'dicomweb',
    series: null,
    seriesNumber: 3001,
  });
  // Stands in for the store, which is what the real one drives through getReport.
  mockCreateReportAsync.mockImplementation(async ({ getReport }) => {
    await getReport();
    return ['created-display-set'];
  });

  const run = (ctx = {}) =>
    promptSaveReport(
      { servicesManager, commandsManager: { runCommand }, extensionManager: {} } as any,
      { trackedStudy: '1.2.3', trackedSeries: ['1.2.3.4'], measurementFilter: () => true, ...ctx },
      { data: { StudyInstanceUID: '1.2.3', viewportId: 'viewport-1', isBackupSave: false } }
    );

  return { run, runCommand, servicesManager };
}

const commandCall = (runCommand: jest.Mock, name: string) =>
  runCommand.mock.calls.find(call => call[0] === name);

describe('promptSaveReport', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('stores the measurements with the series the dialog resolved', async () => {
    const { run, runCommand } = setup();

    await run();

    expect(commandCall(runCommand, 'storeMeasurements')[1]).toMatchObject({
      dataSource: 'dicomweb',
      options: {
        SeriesDescription: 'Measurements',
        SeriesNumber: 3001,
        predecessorImageId: null,
      },
    });
  });

  it('records the report just written as the predecessor of the measurements', async () => {
    const { run, runCommand, servicesManager } = setup();

    await run();

    expect(servicesManager.services.displaySetService.getDisplaySetByUID).toHaveBeenCalledWith(
      'created-display-set'
    );
    expect(commandCall(runCommand, 'recordMeasurementsPredecessor')[1]).toEqual({
      measurements: MEASUREMENTS,
      predecessorImageId: 'wadors:/stored-sr',
    });
  });

  it('records nothing when the stored report cannot be identified', async () => {
    const { run, runCommand } = setup({ storedDisplaySet: {} });

    await run();

    expect(commandCall(runCommand, 'recordMeasurementsPredecessor')).toBeUndefined();
  });

  it('keeps changes made during storage and leaves their predecessor untouched', async () => {
    const { run, runCommand, servicesManager } = setup();
    servicesManager.services.measurementService.beginSave.mockReturnValueOnce({
      measurements: MEASUREMENTS,
      confirm: () => false,
    });
    const result = await run();
    expect(result.createdDisplaySetInstanceUIDs).toEqual(['created-display-set']);
    expect(result.savedMeasurementUIDs).toEqual([]);
    expect(commandCall(runCommand, 'recordMeasurementsPredecessor')).toBeUndefined();
  });

  it('exports the full copy, including hidden rows, and honors an explicit new series', async () => {
    const { run, runCommand, servicesManager } = setup();
    mockCreateReportDialogPrompt.mockResolvedValueOnce({
      action: PROMPT_RESPONSES.CREATE_REPORT,
      dataSourceName: 'dicomweb',
      series: undefined,
    });
    await run({ workingCopyId: 'copy-3' });
    expect(mockCreateReportDialogPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        predecessorImageId: 'wadors:/source-sr',
      })
    );
    expect(commandCall(runCommand, 'saveStructuredReportCopy')[1]).toMatchObject({
      workingCopyId: 'copy-3',
      options: { predecessorImageId: undefined },
    });
    expect(servicesManager.services.measurementService.beginSave).not.toHaveBeenCalled();
    expect(commandCall(runCommand, 'storeMeasurements')).toBeUndefined();
    expect(commandCall(runCommand, 'recordMeasurementsPredecessor')).toBeUndefined();
  });

  it('offers the series of the copy’s own report, loaded again under another id', async () => {
    const { run } = setup({
      catalog: {
        source: OTHER_REPORT,
        reloaded: { ...REPORT, predecessorImageId: 'wadors:/source-sr' },
      },
    });
    await run({ workingCopyId: 'copy-3' });
    expect(mockCreateReportDialogPrompt.mock.calls[0][0].predecessorImageId).toBe(
      'wadors:/source-sr'
    );
  });

  it.each([
    ['no row holds it', {}],
    ['another report holds its id', { source: OTHER_REPORT }],
    [
      'its id holds the SOP instance in another series',
      { source: { ...REPORT, SeriesInstanceUID: '1.2.3.8', predecessorImageId: 'wadors:/x-sr' } },
    ],
    [
      'the row of its SOP instance is in another study',
      { reloaded: { ...REPORT, StudyInstanceUID: '9.9', predecessorImageId: 'wadors:/other-sr' } },
    ],
  ])('offers no series for a copy whose report is unavailable: %s', async (_, catalog: Row) => {
    const { run, runCommand } = setup({ catalog: catalog as Record<string, Row> });
    await run({ workingCopyId: 'copy-3' });
    expect(mockCreateReportDialogPrompt.mock.calls[0][0].predecessorImageId).toBeUndefined();
    // The copy's own save decides; it refuses without the report.
    expect(commandCall(runCommand, 'saveStructuredReportCopy')[1]).toMatchObject({
      workingCopyId: 'copy-3',
    });
    expect(commandCall(runCommand, 'storeMeasurements')).toBeUndefined();
  });

  it('does not confirm or clear local exports', async () => {
    const { run, runCommand } = setup();
    mockCreateReportAsync.mockImplementationOnce(async ({ getReport }) => {
      await getReport();
      return undefined;
    });
    const result = await run();
    expect(result.userResponse).toBe(PROMPT_RESPONSES.CANCEL);
    expect(result.savedMeasurementUIDs).toEqual([]);
    expect(commandCall(runCommand, 'recordMeasurementsPredecessor')).toBeUndefined();
  });

  it('does not store anything when the dialog is cancelled', async () => {
    const { run, runCommand } = setup();
    mockCreateReportDialogPrompt.mockResolvedValue({ action: PROMPT_RESPONSES.CANCEL });

    const result = await run();

    expect(mockCreateReportAsync).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
    expect(result.userResponse).toBe(PROMPT_RESPONSES.CANCEL);
  });
});
