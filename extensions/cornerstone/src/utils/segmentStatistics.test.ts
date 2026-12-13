import { display, segmentation, utilities } from '@cornerstonejs/tools';
import { setupSegmentationDataModifiedHandler } from './segmentationHandlers';

jest.mock('@cornerstonejs/tools', () => {
  const tools = jest.requireActual('@cornerstonejs/tools');
  return {
    ...tools,
    utilities: {
      ...tools.utilities,
      segmentation: {
        ...tools.utilities.segmentation,
        getStatistics: jest.fn(),
      },
    },
  };
});

const worker = jest.mocked(utilities.segmentation.getStatistics);
const target = { segmentationId: 'mask', segmentIndex: 1 };
const axis = { annotationUID: 'a' };
const values = (value = 123) => ({ 1: { array: [{ name: 'mean', value, unit: 'HU' }] } }) as never;

function add(segmentationId = 'mask') {
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {}, 2: {} },
      representation: { type: 'Labelmap', data: { imageIds: [] } },
      source: { FrameOfReferenceUID: 'frame' },
    },
  ] as never);
}

function pane(id: string, group?: number) {
  return {
    id,
    renderingEngineId: 'engine',
    type: 'planar',
    element: document.createElement('div'),
    group,
    getFrameOfReferenceUID: () => 'frame',
    getViewReference() {
      return {
        FrameOfReferenceUID: 'frame',
        dimensionGroupNumber: this.group,
        displaySetId: 'source',
      };
    },
    getDisplaySets: () => [{ displaySetId: 'source' }],
  };
}

function start(dynamic = false, disabled = false) {
  add();
  const panes = {
    left: pane('left', dynamic ? 10 : undefined),
    right: pane('right', dynamic ? 20 : undefined),
  };
  const stop = jest.fn();
  let onChange;
  const subscribe = jest.fn((_event, fn) => {
    onChange = fn;
    return { unsubscribe: stop };
  });
  const runCommand = jest.fn();
  const { unsubscribe } = setupSegmentationDataModifiedHandler({
    segmentationService: {
      subscribe,
      EVENTS: { SEGMENTATION_DATA_MODIFIED: 'data' },
      getSegmentation: segmentation.state.getSegmentation,
      getViewportDisplay: id => display.forViewport(panes[id]),
    },
    customizationService: {
      getCustomization: key => (key.endsWith('readableText') ? { mean: 'Mean' } : disabled),
    },
    commandsManager: { runCommand },
    cornerstoneViewportService: {
      getViewportIds: () => Object.keys(panes),
      getCornerstoneViewport: id => panes[id],
    },
    viewportGridService: { getActiveViewportId: () => 'right' },
  });
  expect(subscribe).toHaveBeenCalledWith('data', expect.any(Function));
  return {
    panes,
    stop,
    runCommand,
    unsubscribe,
    change: (dimensionGroupNumber?: number, segmentationId = 'mask', voxelsUnchanged = false) =>
      onChange({ segmentationId, dimensionGroupNumber, voxelsUnchanged }),
  };
}
function stats(id = 'mask') {
  return segmentation.state.getSegmentation(id).segments[1].cachedStats as any;
}
beforeEach(() => {
  jest.useFakeTimers();
  worker.mockImplementation(async ({ viewport }) =>
    values(viewport?.getViewReference()?.dimensionGroupNumber ?? 123)
  );
});
afterEach(() => {
  jest.useRealTimers();
  segmentation.removeAllSegmentations();
  jest.resetAllMocks();
});

it('debounces strokes per mask and updates only the computed fields', async () => {
  const { change } = start();
  add('second');
  change();
  change();
  change(undefined, 'second');
  await jest.advanceTimersByTimeAsync(999);
  expect(worker).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(worker).toHaveBeenCalledTimes(2);
  expect(stats().namedStats.mean.value).toBe(123);
  expect(stats('second').namedStats.mean.value).toBe(123);
});

it('keeps two results for two visible groups and refreshes only an existing measurement', async () => {
  const { change, runCommand } = start(true);
  segmentation.updateSegment(target, {
    cachedStats: { dimensionGroups: { 10: { namedStats: { bidirectional: axis } } } },
  });
  change(10);
  change(20);
  await jest.advanceTimersByTimeAsync(1000);
  expect(stats().dimensionGroups).toMatchObject({
    10: { namedStats: { bidirectional: axis, mean: { value: 10 } } },
    20: { namedStats: { mean: { value: 20 } } },
  });
  expect(worker).toHaveBeenCalledTimes(2);
  expect(runCommand).toHaveBeenCalledTimes(1);
  expect(runCommand).toHaveBeenCalledWith('runSegmentBidirectional', {
    ...target,
    viewportId: 'left',
    navigate: false,
  });
});

it('keeps the successful calculation when another group fails first', async () => {
  const { change } = start(true);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    worker
      .mockRejectedValueOnce(new Error('Missing reference'))
      .mockImplementationOnce(
        () => new Promise(resolve => setTimeout(() => resolve(values(10)), 20))
      );
    change(10);
    change(20);
    await jest.advanceTimersByTimeAsync(1020);
    expect(stats().dimensionGroups[10].namedStats.mean.value).toBe(10);
    expect(stats().dimensionGroups[20]).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      'Cannot update segment statistics',
      'mask',
      expect.any(Error)
    );
  } finally {
    warn.mockRestore();
  }
});

it('merges an axis that completed during calculation', async () => {
  const { change } = start();
  let resolve;
  worker.mockReturnValueOnce(
    new Promise(done => {
      resolve = () => done(values());
    })
  );
  change();
  await jest.advanceTimersByTimeAsync(1000);
  segmentation.updateSegment(target, { cachedStats: { namedStats: { bidirectional: axis } } });
  resolve();
  await jest.advanceTimersByTimeAsync(0);
  expect(stats().namedStats).toMatchObject({ bidirectional: axis, mean: { value: 123 } });
});

it.each(['reload', 'new data', 'unmount', 'phase', 'pane replaced'])(
  'discards a result after %s',
  async reason => {
    const { change, panes, unsubscribe, stop } = start(true);
    let resolve;
    worker.mockReturnValueOnce(
      new Promise(done => {
        resolve = () => done(values());
      })
    );
    change(10);
    await jest.advanceTimersByTimeAsync(1000);
    if (reason === 'reload') {
      segmentation.removeSegmentation('mask');
      add();
    }
    if (reason === 'new data')
      segmentation.triggerSegmentationEvents.triggerSegmentationDataModified('mask');
    if (reason === 'unmount') {
      unsubscribe();
      expect(stop).toHaveBeenCalledTimes(1);
    }
    if (reason === 'phase') panes.left.group = 11;
    if (reason === 'pane replaced') panes.left = pane('left', 10);
    resolve();
    await jest.advanceTimersByTimeAsync(0);
    expect(stats()?.dimensionGroups).toBeUndefined();
  }
);

it.each(['unloaded', 'disabled', 'playback', 'unsubscribed', 'unknown group', 'missing'])(
  'avoids unnecessary jobs when %s',
  async reason => {
    const { change, unsubscribe } = start(true, reason === 'disabled');
    change(
      reason === 'unknown group' ? 3 : 10,
      reason === 'missing' ? 'none' : 'mask',
      reason === 'playback'
    );
    if (reason === 'unloaded') {
      segmentation.removeSegmentation('mask');
      add();
    }
    if (reason === 'unsubscribed') unsubscribe();
    await jest.advanceTimersByTimeAsync(1000);
    expect(worker).not.toHaveBeenCalled();
  }
);

it('keeps previous data when the worker returns nothing', async () => {
  const { change } = start();
  worker.mockResolvedValueOnce(null);
  change();
  await jest.advanceTimersByTimeAsync(1000);
  expect(worker).toHaveBeenCalledTimes(1);
  expect(stats()?.namedStats).toBeUndefined();
});
