import { Machine, interpret } from 'xstate';

import { machineConfiguration, defaultOptions, RESPONSE } from './measurementTrackingMachine';

/** Runs the machine with its default options and the given services and actions. */
function start({ services = {}, actions = {}, guards = {} } = {}) {
  const machine = Machine(machineConfiguration, {
    ...defaultOptions,
    services: { ...defaultOptions.services, ...services },
    actions: { ...defaultOptions.actions, ...actions },
    guards: {
      ...defaultOptions.guards,
      isLabelOnMeasure: () => false,
      isLabelOnMeasureAndShouldKillMachine: () => false,
      simplifiedAndLoadSR: () => false,
      ...guards,
    },
  });
  return interpret(machine).start();
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('measurement tracking machine', () => {
  function trackingWith(promptSaveReport) {
    const clearSavedMeasurements = jest.fn();
    const showStructuredReportDisplaySetInActiveViewport = jest.fn();
    const service = start({
      services: { promptSaveReport },
      actions: { clearSavedMeasurements, showStructuredReportDisplaySetInActiveViewport },
    });
    service.send('SET_TRACKED_SERIES', { StudyInstanceUID: 'study-1', SeriesInstanceUIDs: ['ct'] });
    service.send('SET_DIRTY', { SeriesInstanceUID: 'ct' });
    return { service, clearSavedMeasurements, showStructuredReportDisplaySetInActiveViewport };
  }

  it('clears the tracked work only after the report is stored', async () => {
    const { service, clearSavedMeasurements, showStructuredReportDisplaySetInActiveViewport } =
      trackingWith(async () => ({
        userResponse: RESPONSE.CREATE_REPORT,
        createdDisplaySetInstanceUIDs: ['sr-new'],
        savedMeasurementUIDs: ['stored-row'],
        isBackupSave: true,
        viewportId: 'vp',
      }));
    expect(service.state.context.isDirty).toBe(true);

    service.send('SAVE_REPORT', { viewportId: 'vp', isBackupSave: true });
    await settle();

    expect(service.state.value).toBe('idle');
    expect(service.state.context.isDirty).toBe(false);
    expect(clearSavedMeasurements).toHaveBeenCalledTimes(1);
    expect(showStructuredReportDisplaySetInActiveViewport).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'a save with concurrent edits',
      async () => ({
        userResponse: RESPONSE.CREATE_REPORT,
        isBackupSave: true,
        savedMeasurementUIDs: [],
      }),
      'tracking',
    ],
    // A download or a clipboard copy comes back as a cancel.
    [
      'a local export',
      async () => ({ userResponse: RESPONSE.CANCEL, isBackupSave: true }),
      'tracking',
    ],
    ['a dialog that gave nothing', async () => null, 'tracking'],
    [
      'a failure',
      async () => {
        throw new Error('503');
      },
      'tracking',
    ],
  ])('keeps the measurements after %s', async (_name, promptSaveReport, state) => {
    const { service, clearSavedMeasurements } = trackingWith(promptSaveReport);

    service.send('SAVE_REPORT', { viewportId: 'vp', isBackupSave: true });
    await settle();

    expect(service.state.value).toBe(state);
    expect(clearSavedMeasurements).not.toHaveBeenCalled();
    expect(service.state.context.isDirty).toBe(true);
    service.stop();
  });
});
