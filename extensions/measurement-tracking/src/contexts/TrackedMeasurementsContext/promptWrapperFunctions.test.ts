import { Machine, interpret } from 'xstate';
import { defaultOptions, machineConfiguration, RESPONSE } from './measurementTrackingMachine';
import { promptTrackNewSeriesWrapper, promptTrackNewStudyWrapper } from './promptWrapperFunctions';
import promptTrackNewSeries from './promptTrackNewSeries';
import promptTrackNewStudy from './promptTrackNewStudy';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/** Tracks a CT, deletes all its drawings and undoes that. The prompts are the real ones. */
function restoreByUndo(measurementTrackingMode: string, isDirty: boolean) {
  const dialogs = [];
  const drawing = { isDirty, referenceStudyUID: 'study', referenceSeriesUID: 'ct' };
  const stored = [];
  const dialogService = { show: dialog => dialogs.push(dialog), hide: () => undefined };
  const prompts = {
    'measurement.promptTrackNewStudy': promptTrackNewStudy,
    'measurement.promptTrackNewSeries': promptTrackNewSeries,
  };
  const system = {
    extensionManager: { appConfig: { measurementTrackingMode } },
    servicesManager: {
      services: {
        customizationService: { getCustomization: id => prompts[id] },
        measurementService: { getMeasurements: filter => stored.filter(filter) },
        uiViewportDialogService: dialogService,
        UIViewportDialogService: dialogService,
      },
    },
  };
  const tracking = interpret(
    Machine(machineConfiguration, {
      actions: {
        ...defaultOptions.actions,
        clearAllMeasurements: () => undefined,
        discardPreviouslyTrackedMeasurements: () => undefined,
      },
      guards: { ...defaultOptions.guards, isLabelOnMeasure: () => false },
      services: {
        promptTrackNewStudy: promptTrackNewStudyWrapper.bind(null, system),
        promptTrackNewSeries: promptTrackNewSeriesWrapper.bind(null, system),
        promptSaveReport: () => new Promise(() => undefined),
      },
    })
  ).start();
  const series = { StudyInstanceUID: 'study', SeriesInstanceUIDs: ['ct'] };
  tracking.send('SET_TRACKED_SERIES', series);
  tracking.send('UNTRACK_ALL', { trackedStudy: 'study', trackedSeries: ['ct'] });
  // An undo restores the tracked series first, and then the drawings.
  tracking.send('SET_TRACKED_SERIES', series);
  stored.push(drawing);

  return {
    tracking,
    drawing,
    dialogs,
    measureOn: async (StudyInstanceUID: string, SeriesInstanceUID: string) => {
      tracking.send('TRACK_SERIES', { StudyInstanceUID, SeriesInstanceUID, viewportId: 'pane' });
      await settle();
    },
    answer: async (response: number) => {
      dialogs.at(-1).onSubmit(response);
      await settle();
    },
  };
}

it('offers to save restored unsaved drawings before it tracks another study', async () => {
  const { tracking, dialogs, measureOn, answer } = restoreByUndo('simplified', true);
  await measureOn('other', 'mr');
  expect(dialogs.map(({ type }) => type)).toEqual(['warning']);
  await answer(RESPONSE.CREATE_REPORT);
  expect(tracking.state.value).toBe('promptSaveReport');
});

it('tracks another study at once when a report holds the restored drawings', async () => {
  const { tracking, dialogs, measureOn } = restoreByUndo('simplified', false);
  await measureOn('other', 'mr');
  expect(dialogs).toEqual([]);
  expect(tracking.state.context).toMatchObject({ trackedStudy: 'other', trackedSeries: ['mr'] });
});

it.each([
  ['another study', 'other', RESPONSE.SET_STUDY_AND_SERIES],
  ['a new report for another series', 'study', RESPONSE.CREATE_REPORT],
])('goes by the drawings as they are when the user answers, for %s', async (_name, study, yes) => {
  const { drawing, dialogs, measureOn, answer } = restoreByUndo('standard', false);
  await measureOn(study, 'mr');
  drawing.isDirty = true;
  await answer(yes);
  expect(dialogs.map(({ type }) => type)).toEqual(['info', 'warning']);
});
