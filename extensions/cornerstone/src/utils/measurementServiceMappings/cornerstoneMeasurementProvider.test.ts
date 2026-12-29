/** Unsaved work through the undo history of the real Cornerstone annotation store. */
import { eventTarget, triggerEvent, utilities } from '@cornerstonejs/core';
import { addTool, annotation, Enums, LengthTool, type Types } from '@cornerstonejs/tools';
import { MeasurementService } from '@ohif/core';
import { getOutdatedMark, markOutdated, settleOutdated } from '../outdatedBidirectionals';
import { createCornerstoneMeasurementProvider } from './cornerstoneMeasurementProvider';

/** The panes and the lines that each would draw. No viewport is mounted. */
const mockPanes: { id: string; draws: string[]; isDestroyed?: boolean }[] = [];
const mockRedraw = jest.fn();
jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElements: () => mockPanes.map(viewport => ({ viewport })),
}));
jest.mock('@cornerstonejs/tools', () => {
  const real = jest.requireActual('@cornerstonejs/tools');
  return {
    ...real,
    context: {
      forViewport: ({ draws, isDestroyed }) => {
        if (isDestroyed) {
          throw new Error('Viewport is not enabled');
        }
        return { inspect: ({ annotationUID }) => ({ wouldDraw: draws.includes(annotationUID) }) };
      },
    },
    utilities: {
      ...real.utilities,
      triggerAnnotationRender: panes => mockRedraw(panes.map(({ id }) => id)),
    },
  };
});

const history = utilities.HistoryMemo.DefaultHistoryMemo;
let service: MeasurementService;
let disconnect: () => void;

const length = (annotationUID: string) =>
  ({
    annotationUID,
    metadata: { toolName: 'Length', FrameOfReferenceUID: 'frame' },
    data: { handles: { points: [] } },
  }) as Types.Annotation;

/** Adds a finished drawing with its undo step, as a tool does. */
function draw(uid: string) {
  const record = length(uid);
  annotation.state.addAnnotation(record, { collectionId: 'default', recordHistory: true });
  triggerEvent(eventTarget, Enums.Events.ANNOTATION_COMPLETED, { annotation: record });
}

/** Each stored measurement, and whether it is unsaved. */
const unsaved = () => Object.fromEntries(service.getMeasurements().map(m => [m.uid, m.isDirty]));

beforeEach(() => {
  history.clear();
  service = new MeasurementService();
  const source = service.createSource('Cornerstone', '1');
  service.addMapping(source, 'Length', ({ annotation: record }) => ({
    label: (record as Types.Annotation).data.label,
  }));
  disconnect = service.connectSource(source, createCornerstoneMeasurementProvider());
});

afterEach(() => {
  service.onModeExit();
  disconnect();
});

it('keeps a drawing unsaved through undo and redo of the drawing and of its delete', () => {
  draw('a');
  history.undo();
  expect(unsaved()).toEqual({});
  history.redo();
  expect(unsaved()).toEqual({ a: true });

  service.remove('a');
  for (const round of [1, 2]) {
    history.undo();
    expect([round, unsaved()]).toEqual([round, { a: true }]);
    history.redo();
    expect([round, unsaved()]).toEqual([round, {}]);
  }
});

it('brings each measurement back from a delete of all as it was, saved or not', () => {
  draw('saved');
  expect(service.beginSave(() => true).confirm()).toBe(true);
  draw('new');
  expect(service.clearMeasurements()).toHaveLength(2);

  history.undo();
  expect(unsaved()).toEqual({ saved: false, new: true });
});

it('tells of a changed segment, without unsaved work, until it is disconnected', () => {
  const updated = jest.fn();
  service.subscribe(MeasurementService.EVENTS.MEASUREMENT_UPDATED, ({ measurement }) =>
    updated(measurement.uid)
  );
  annotation.state.addAnnotations([length('a'), length('b')], { collectionId: 'default' });
  markOutdated([annotation.state.getAnnotation('a')]);
  expect(updated.mock.calls).toEqual([['a']]);
  expect(unsaved()).toEqual({ a: false, b: false });

  disconnect();
  markOutdated([annotation.state.getAnnotation('b')]);
  expect(updated).toHaveBeenCalledTimes(1);
  annotation.state.removeAllAnnotations();
});

it('draws outdated lines again, once in each pane that shows one, until it is disconnected', () => {
  addTool(LengthTool);
  const measured = length('a');
  measured.data.cachedStats = { 'imageId:a': { length: 10, unit: 'mm' } };
  annotation.state.addAnnotations([measured, length('b'), length('c')], {
    collectionId: 'default',
  });
  const [a, b, c] = ['a', 'b', 'c'].map(uid => annotation.state.getAnnotation(uid));
  mockPanes.push(
    { id: 'both', draws: ['a', 'b'] },
    { id: 'other phase', draws: ['c'] },
    { id: 'closed', draws: ['a'], isDestroyed: true }
  );
  mockRedraw.mockClear();
  history.clear();
  try {
    markOutdated([a, b]);
    expect(mockRedraw.mock.calls).toEqual([[['both']]]);
    // The same axes: its note goes.
    settleOutdated(a, getOutdatedMark(a), true);
    expect(mockRedraw.mock.calls).toEqual([[['both']], [['both']]]);
    expect(unsaved()).toEqual({ a: false, b: false, c: false });
    expect(history.canUndo).toBe(false);

    // An edit in the panel redraws its line as before.
    service.update('c', { label: 'Lesion' });
    expect(mockRedraw).toHaveBeenLastCalledWith(['other phase']);

    disconnect();
    mockRedraw.mockClear();
    markOutdated([c]);
    expect(mockRedraw).not.toHaveBeenCalled();
  } finally {
    mockPanes.length = 0;
    annotation.state.removeAllAnnotations();
  }
});

it('keeps stored findings and new imports clean, also with the UID of a deleted drawing', () => {
  draw('a');
  service.remove('a');
  annotation.state.addAnnotations([length('a')], { collectionId: 'default' });
  annotation.state.addAnnotations([length('stored')], { collectionId: 'sr', readOnly: true });
  service.toggleVisibilityMeasurement('stored');
  expect(service.remove('stored')).toBe(false);
  expect(unsaved()).toEqual({ a: false, stored: false });
});
