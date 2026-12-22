/** Unsaved work through the undo history of the real Cornerstone annotation store. */
import { eventTarget, triggerEvent, utilities } from '@cornerstonejs/core';
import { annotation, Enums, type Types } from '@cornerstonejs/tools';
import { MeasurementService } from '@ohif/core';
import { createCornerstoneMeasurementProvider } from './cornerstoneMeasurementProvider';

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
  service.addMapping(
    source,
    'Length',
    [{}],
    () => undefined,
    ({ annotation: record }) => ({
      label: (record as Types.Annotation).data.label,
    })
  );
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

it('keeps stored findings and new imports clean, also with the UID of a deleted drawing', () => {
  draw('a');
  service.remove('a');
  annotation.state.addAnnotations([length('a')], { collectionId: 'default' });
  annotation.state.addAnnotations([length('stored')], { collectionId: 'sr', readOnly: true });
  service.toggleVisibilityMeasurement('stored');
  expect(service.remove('stored')).toBe(false);
  expect(unsaved()).toEqual({ a: false, stored: false });
});
