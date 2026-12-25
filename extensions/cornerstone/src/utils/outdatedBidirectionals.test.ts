import { Enums, eventTarget, triggerEvent, utilities } from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  Enums as csToolsEnums,
  SegmentBidirectionalTool,
  type Types as cstTypes,
} from '@cornerstonejs/tools';

import {
  awaitsDrawing,
  getOutdatedBidirectionals,
  getOutdatedMark,
  isBidirectionalOutdated,
  isKeptForReader,
  markOutdated,
  markUnsure,
  noteFoundAxes,
  settleOutdated,
  settleUnsure,
  subscribeToOutdatedBidirectionals,
  withOutdatedNote,
} from './outdatedBidirectionals';
import { setupSegmentBidirectionalHandler } from './segmentationHandlers';

const { state } = annotation;
const sizeOf = (length: number) => ({ 'imageId:a': { length, width: 5, unit: 'mm' } });
/** A stored bidirectional that was measured, as the live record of Cornerstone. */
function add(annotationUID: string) {
  state.addAnnotation({
    annotationUID,
    metadata: {
      toolName: 'SegmentBidirectional',
      FrameOfReferenceUID: 'FOR',
      segmentationId: 'seg',
      segmentIndex: 1,
    },
    data: { handles: { points: [[1, 2, 3]] }, cachedStats: sizeOf(10) },
  } as never);
  return state.getAnnotation(annotationUID);
}
beforeAll(() => addTool(SegmentBidirectionalTool));
const told = jest.fn();
let unsubscribe: () => void;

beforeEach(() => {
  told.mockClear();
  unsubscribe = subscribeToOutdatedBidirectionals(told);
});
afterEach(() => {
  unsubscribe();
  state.removeAllAnnotations();
});

it('tells once that a line is outdated, and once that it is right again', () => {
  const [line, other] = [add('line'), add('other')];
  expect(isBidirectionalOutdated('line')).toBe(false);
  markOutdated([line, other]);
  markOutdated([line]);
  expect(getOutdatedBidirectionals()).toEqual([line, other]);
  settleOutdated(line, getOutdatedMark(line), true);
  expect(told.mock.calls).toEqual([[['line', 'other']], [['line']]]);
  expect([isBidirectionalOutdated('line'), isBidirectionalOutdated('other')]).toEqual([
    false,
    true,
  ]);

  unsubscribe();
  markOutdated([line]);
  expect(told).toHaveBeenCalledTimes(2);
});

it('keeps the mark of a newer change when an older search ends', () => {
  const line = add('line');
  markOutdated([line]);
  const older = getOutdatedMark(line);
  markOutdated([line]);
  settleOutdated(line, older, true);
  expect(isBidirectionalOutdated('line')).toBe(true);
  expect(getOutdatedMark(line).compared).toBeUndefined();
});

it('keeps a line outdated that has other axes than its shape', () => {
  const line = add('line');
  markOutdated([line]);
  settleOutdated(line, getOutdatedMark(line), false);
  expect(isBidirectionalOutdated('line')).toBe(true);
  expect(told).toHaveBeenCalledTimes(1);
});

it('follows the record: gone when deleted, back with an undo, and not on another with its UID', () => {
  markOutdated([add('line')]);
  state.removeAnnotation('line', { recordHistory: true });
  expect(isBidirectionalOutdated('line')).toBe(false);
  utilities.HistoryMemo.DefaultHistoryMemo.undo();
  expect(isBidirectionalOutdated('line')).toBe(true);

  state.removeAnnotation('line');
  add('line');
  expect(isBidirectionalOutdated('line')).toBe(false);
});

describe('after an edit that does not say whether the segment changed', () => {
  const shape = { voxels: 12 };
  const unsure = (line: cstTypes.Annotation, known = shape) => markUnsure([line], () => known);

  it('is outdated, and right again without a change', () => {
    const line = add('line');
    unsure(line);
    expect(getOutdatedMark(line).unsure).toEqual({ before: undefined, shape });
    // The shape from before the first such edit counts.
    unsure(line, { voxels: 13 });
    expect(getOutdatedMark(line).unsure.shape).toBe(shape);
    settleUnsure(line, false);
    expect(isBidirectionalOutdated('line')).toBe(false);
    expect(told.mock.calls).toEqual([[['line']], [['line']]]);
  });

  it('stays outdated with a change, or when an edit before it changed the segment', () => {
    const line = add('line');
    unsure(line);
    settleUnsure(line, true);
    expect(getOutdatedMark(line)).toEqual({ points: [[1, 2, 3]] });

    unsure(line);
    settleUnsure(line, false);
    expect(getOutdatedMark(line)).toEqual({ points: [[1, 2, 3]] });
  });

  it('waits for its drawing again, as before the edit', () => {
    const line = add('line');
    line.data.cachedStats = {};
    markOutdated([line]);
    settleOutdated(line, getOutdatedMark(line), true);
    expect(awaitsDrawing(line)).toBe(true);
    unsure(line);
    expect(awaitsDrawing(line)).toBe(false);
    settleUnsure(line, false);
    expect(awaitsDrawing(line)).toBe(true);
  });

  it('is kept for the reader who corrected it, until its segment is known to have changed', () => {
    const line = add('line');
    noteFoundAxes(line);
    unsure(line);
    expect(isKeptForReader(line)).toBe(false);
    line.data.handles.points = [[4, 5, 6]];
    expect(isKeptForReader(line)).toBe(true);
    // An undo that adds it again does not make the correction the axes that were found.
    noteFoundAxes(line);
    expect(isKeptForReader(line)).toBe(true);
    settleUnsure(line, true);
    expect(isKeptForReader(line)).toBe(false);
  });

  it('is certain once the reader measured it', () => {
    const line = add('line');
    line.data.cachedStats = {};
    unsure(line);
    settleOutdated(line, getOutdatedMark(line), true);
    settleUnsure(line, false);
    expect(awaitsDrawing(line)).toBe(true);
  });
});

describe('the text of a line on the image', () => {
  const NOTE = 'Segment changed';
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  let line: cstTypes.Annotation;
  /** What a site writes: always the same array, which stays its own. */
  const siteLines = ['Site 10'];
  const site = jest.fn((..._args: unknown[]) => siteLines);
  const note = () => NOTE;
  const getTextLines = withOutdatedNote(site, note);
  const text = (data = line.data) => getTextLines(data, 'imageId:a');

  beforeEach(() => {
    history.clear();
    line = add('line');
  });

  it('is that of the site, with its receiver and arguments, and then the note', () => {
    const tool = {};
    expect(getTextLines.call(tool, line.data, 'imageId:a', 'more')).toBe(siteLines);
    expect(site).toHaveBeenLastCalledWith(line.data, 'imageId:a', 'more');
    expect(site.mock.contexts.at(-1)).toBe(tool);

    markOutdated([line]);
    expect([text(), text()]).toEqual([
      ['Site 10', NOTE],
      ['Site 10', NOTE],
    ]);
    expect(siteLines).toEqual(['Site 10']);
    // The same axes prove it right.
    settleOutdated(line, getOutdatedMark(line), true);
    expect(text()).toBe(siteLines);
  });

  it.each([[undefined], [[]]])('stays away when the site writes %j', nothing => {
    markOutdated([line]);
    expect(withOutdatedNote(() => nothing, note)(line.data, 'imageId:a')).toBe(nothing);
  });

  it('says it once, also when a formatter comes back', () => {
    expect(withOutdatedNote(getTextLines, note)).toBe(getTextLines);
    markOutdated([line]);
    expect(withOutdatedNote(getTextLines, note)(line.data, 'imageId:a')).toEqual(['Site 10', NOTE]);
  });

  it('keeps the note through a lock, an edit of the label, a delete, and their undo', () => {
    markOutdated([line]);
    annotation.get('line').lock();
    expect(text()).toEqual(['Site 10', NOTE]);
    annotation.get('line').unlock();
    history.clear();
    state.updateAnnotationData('line', { label: 'Lesion' }, { recordHistory: true });
    expect([line.data.label, text()]).toEqual(['Lesion', ['Site 10', NOTE]]);
    history.undo();
    expect([line.data.label, text()]).toEqual([undefined, ['Site 10', NOTE]]);

    state.removeAnnotation('line', { recordHistory: true });
    expect(text()).toEqual(['Site 10']);
    history.undo();
    expect(text()).toEqual(['Site 10', NOTE]);
  });

  it.each([['line'], ['other']])(
    'has no note on another record with the same data, as "%s"',
    annotationUID => {
      markOutdated([line]);
      const { data, metadata } = line;
      state.removeAnnotation('line');
      state.addAnnotation({ annotationUID, metadata, data } as never);
      expect(state.getAnnotation(annotationUID).data).toBe(data);
      expect(text(data)).toEqual(['Site 10']);

      // Its own mark counts.
      markOutdated([state.getAnnotation(annotationUID)]);
      expect(text(data)).toEqual(['Site 10', NOTE]);
    }
  );

  it('has no note for data that the line has no more', () => {
    markOutdated([line]);
    const { data } = line;
    line.data = { ...data };
    expect([text(data), text()]).toEqual([['Site 10'], ['Site 10']]);
  });
});

describe('a line of a changed shape that got the new axes', () => {
  const { ANNOTATION_MODIFIED, ANNOTATION_RENDERED } = csToolsEnums.Events;
  const { HandlesUpdated, StatsUpdated } = csToolsEnums.ChangeTypes;
  const element = document.createElement('div');
  let line: cstTypes.Annotation;
  let stop: () => void;

  /** Gives it other points, as `hydrate` and a drag do: they have no size yet. */
  function move(x: number) {
    line.data.handles.points = [[x, 2, 3]];
    empty();
    triggerEvent(eventTarget, ANNOTATION_MODIFIED, {
      annotation: line,
      changeType: HandlesUpdated,
    });
  }
  /** As Cornerstone does for a new calibration of the image, and for new points. */
  function empty() {
    line.data.cachedStats = {};
    line.invalidated = true;
  }
  const render = () => triggerEvent(element, ANNOTATION_RENDERED, {});
  /** Cornerstone measures a line while it draws it, and tells so before the pane is rendered. */
  function measure(tells = true) {
    line.data.cachedStats = sizeOf(16);
    line.invalidated = false;
    if (tells) {
      triggerEvent(eventTarget, ANNOTATION_MODIFIED, {
        annotation: line,
        changeType: StatsUpdated,
      });
    }
  }
  const settle = () => settleOutdated(line, getOutdatedMark(line), true);
  const isOutdated = () => isBidirectionalOutdated('line');

  beforeEach(() => {
    stop = setupSegmentBidirectionalHandler({
      segmentationService: {
        getSegmentation: () => ({ segments: { 1: { cachedStats: {} } } }),
        setSegmentCachedStats: jest.fn(),
      },
      viewportGridService: { getActiveViewportId: () => undefined },
      cornerstoneViewportService: {},
    } as never).unsubscribe;
    triggerEvent(eventTarget, Enums.Events.ELEMENT_ENABLED, { element });
    line = add('line');
    markOutdated([line]);
  });
  afterEach(() => stop());

  it.each([
    ['measures it', () => measure()],
    ['renders it, without a word of the measurement', () => (measure(false), render())],
  ])('is outdated until a pane %s, and is not searched for again', (_, draw) => {
    move(4);
    settle();
    render();
    expect([isOutdated(), awaitsDrawing(line)]).toEqual([true, true]);
    expect(getOutdatedBidirectionals()).toEqual([]);
    expect(told).toHaveBeenCalledTimes(1);

    draw();
    expect(isOutdated()).toBe(false);
    expect(told.mock.calls).toEqual([[['line']], [['line']]]);
  });

  it('is right at once when a pane drew it before the command ended', () => {
    move(4);
    measure();
    expect(isOutdated()).toBe(true);
    settle();
    expect(isOutdated()).toBe(false);
  });

  it('has the same axes: right at once with its size, else when it is drawn', () => {
    settle();
    expect(isOutdated()).toBe(false);

    empty();
    markOutdated([line]);
    settle();
    expect(isOutdated()).toBe(true);
    measure();
    expect(isOutdated()).toBe(false);
  });

  it('is not proved by a size of its old points', () => {
    // Its result stays, and Cornerstone knows what it measured.
    line.data.handles.points = [[4, 2, 3]];
    line.invalidated = false;
    settle();
    triggerEvent(eventTarget, ANNOTATION_MODIFIED, { annotation: line, changeType: StatsUpdated });
    render();
    expect(isOutdated()).toBe(true);
  });

  it.each([
    ['another edit of the segment', () => markOutdated([line]), true],
    ['a move by the reader', () => move(7), true],
    ['a move by the reader that was taken back', () => (move(7), move(4)), false],
    ['a calibration of its image', empty, false],
  ])('after %s', (_, change, staysOutdated) => {
    move(4);
    settle();
    change();
    render();
    expect(isOutdated()).toBe(true);
    measure();
    expect(isOutdated()).toBe(staysOutdated);
  });

  it('is not mixed up with another line that has its UID', () => {
    move(4);
    settle();
    state.removeAnnotation('line');
    markOutdated([add('line')]);
    measure();
    expect(isOutdated()).toBe(true);
    // An undo can bring the first one back. The size of the other one says nothing of it.
    expect(awaitsDrawing(line)).toBe(true);
  });
});
