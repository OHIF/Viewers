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

// Every report here is the only loaded one: a question would find no dialog service.
jest.mock('@ohif/ui-next', () => ({ Button: () => null }));

import promptSaveReport from './promptSaveReport';

const DRAWINGS = [
  { uid: 'measurement-1', collectionId: 'default' },
  { uid: 'measurement-2', collectionId: 'default' },
];
/** The findings of a report that is loaded, and of one that is only open. */
const LOADED = [
  { uid: 'finding-1', collectionId: 'loaded' },
  { uid: 'finding-2', collectionId: 'loaded' },
];
const STORED = [{ uid: 'stored-1', collectionId: 'sr', isReadOnly: true }];
/** A measurement that the application protects. */
const PROTECTED = [{ uid: 'protected-1', collectionId: 'default', isReadOnly: true }];

function setup({
  storedDisplaySet = { predecessorImageId: 'wadors:/stored-sr' },
  measurements = DRAWINGS as { uid: string; collectionId: string }[],
}: {
  storedDisplaySet?: { predecessorImageId?: string };
  measurements?: { uid: string; collectionId: string }[];
} = {}) {
  const runCommand = jest.fn();
  const servicesManager = {
    services: {
      measurementService: {
        getMeasurements: filter => measurements.filter(filter),
        beginSave: jest.fn(filter => ({
          measurements: measurements.filter(filter),
          confirm: (): boolean => true,
        })),
      },
      structuredReportService: {
        getUnlockedReport: (id: string) => (id === 'loaded' ? {} : undefined),
        getPredecessorImageId: () => 'wadors:/source-sr',
      },
      displaySetService: {
        getDisplaySetByUID: jest.fn((id: string) =>
          id === 'created-display-set' ? storedDisplaySet : undefined
        ),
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
      measurements: DRAWINGS,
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
      measurements: DRAWINGS,
      confirm: () => false,
    });
    const result = await run();
    expect(result.createdDisplaySetInstanceUIDs).toEqual(['created-display-set']);
    expect(result.savedMeasurementUIDs).toEqual([]);
    expect(commandCall(runCommand, 'recordMeasurementsPredecessor')).toBeUndefined();
  });

  it('saves a loaded report as a new version of it, and honors an explicit new series', async () => {
    const { run, runCommand } = setup({ measurements: [...LOADED, ...STORED] });
    mockCreateReportDialogPrompt.mockResolvedValueOnce({
      action: PROMPT_RESPONSES.CREATE_REPORT,
      dataSourceName: 'dicomweb',
      series: undefined,
    });

    await run();

    expect(mockCreateReportDialogPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ predecessorImageId: 'wadors:/source-sr' })
    );
    const [, options] = commandCall(runCommand, 'saveStructuredReport');
    expect(options).toMatchObject({
      displaySetInstanceUID: 'loaded',
      measurementData: [],
      dataSource: 'dicomweb',
    });
    expect(options.options).toHaveProperty('predecessorImageId', undefined);
    expect(commandCall(runCommand, 'storeMeasurements')).toBeUndefined();
    // The next save finds the original report through its findings.
    expect(commandCall(runCommand, 'recordMeasurementsPredecessor')).toBeUndefined();
  });

  it('writes the drawings of the selection into the same report', async () => {
    const { run, runCommand } = setup({
      measurements: [...DRAWINGS, ...LOADED, ...STORED, ...PROTECTED],
    });

    const result = await run();

    expect(commandCall(runCommand, 'saveStructuredReport')[1]).toMatchObject({
      displaySetInstanceUID: 'loaded',
      measurementData: DRAWINGS,
    });
    expect(result.savedMeasurementUIDs).toHaveLength(DRAWINGS.length + LOADED.length);
    expect(commandCall(runCommand, 'recordMeasurementsPredecessor')[1]).toEqual({
      measurements: DRAWINGS,
      predecessorImageId: 'wadors:/stored-sr',
    });
  });

  it('leaves a loaded report alone when the selection has none of its findings', async () => {
    const { run, runCommand } = setup({ measurements: [...DRAWINGS, ...LOADED] });

    await run({ measurementFilter: row => row.collectionId === 'default' });

    expect(commandCall(runCommand, 'storeMeasurements')[1].measurementData).toEqual(DRAWINGS);
    expect(commandCall(runCommand, 'saveStructuredReport')).toBeUndefined();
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
