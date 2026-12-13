import { Machine } from 'xstate';
import { machineConfiguration, defaultOptions, RESPONSE } from './measurementTrackingMachine';

const machine = Machine(machineConfiguration, {
  ...defaultOptions,
  guards: { ...defaultOptions.guards, simplifiedAndLoadSR: () => false },
});
const series = (...SeriesInstanceUIDs) => ({ StudyInstanceUID: 'study', SeriesInstanceUIDs });
function track(state, ...uids) {
  return machine.transition(state, { type: 'SET_TRACKED_SERIES', ...series(...uids) });
}

it('undoes untrack once and redoes only the series removed by that action', () => {
  const tracked = track(machine.initialState, 'first', 'second');
  const removed = machine.transition(tracked, {
    type: 'UNTRACK_SERIES',
    SeriesInstanceUID: 'first',
  });
  expect(removed.context.trackedSeries).toEqual(['second']);
  let restored = track(removed, 'first');
  restored = track(restored, 'first');
  expect(restored.context.trackedSeries).toEqual(['second', 'first']);
  const replay = machine.transition(restored, {
    type: 'CLEAR_TRACKING_CONTEXT',
    ...series('first'),
  });
  expect(replay.context.trackedSeries).toEqual(['second']);
  expect(replay.actions.some(action => action.type === 'clearAllMeasurements')).toBe(false);
});

it('keeps a save snapshot after the entry to idle cleared tracking', () => {
  const tracked = track(machine.initialState, 'first', 'second');
  const saving = machine.transition(tracked, 'SAVE_REPORT');
  const saved = machine.transition(saving, {
    type: 'done.invoke.measurementTracking.promptSaveReport:invocation[0]',
    data: { userResponse: RESPONSE.CREATE_REPORT, isBackupSave: true },
  });
  expect(saved.value).toBe('idle');
  expect(saved.context).toMatchObject({
    prevTrackedStudy: 'study',
    prevTrackedSeries: ['first', 'second'],
    trackedSeries: [],
  });
  expect(saved.actions.some(action => action.type === 'clearAllMeasurements')).toBe(true);
});

it('does not mix studies or replay a clear into a different reading', () => {
  const tracked = track(machine.initialState, 'first');
  const other = machine.transition(tracked, {
    type: 'SET_TRACKED_SERIES',
    StudyInstanceUID: 'other',
    SeriesInstanceUIDs: ['other-series'],
  });
  expect(other.context.trackedSeries).toEqual(['other-series']);
  const replay = machine.transition(other, { type: 'CLEAR_TRACKING_CONTEXT', ...series('first') });
  expect(replay.context.trackedSeries).toEqual(['other-series']);
});

it('replays untrack all even in strict idle mode, without clearing measurements twice', () => {
  const tracked = track(machine.initialState, 'first');
  const cleared = machine.transition(tracked, 'UNTRACK_ALL');
  expect(cleared.context.trackedSeries).toEqual([]);
  expect(cleared.context.prevTrackedSeries).toEqual(['first']);
  for (const state of [machine.initialState, track(cleared, 'first')]) {
    const replay = machine.transition(state, {
      type: 'CLEAR_TRACKING_CONTEXT',
      ...series('first'),
    });
    expect(replay.context.trackedSeries).toEqual([]);
    expect(replay.actions.some(action => action.type === 'clearAllMeasurements')).toBe(false);
  }
});
