jest.mock('@ohif/extension-cornerstone', () => ({ Enums: jest.requireActual('./enums') }));
jest.mock('./initCornerstoneTools', () => ({ toolNames: {} }));
jest.mock('./tools/CalibrationLineTool', () => ({}));
jest.mock('./utils/measurementServiceMappings/measurementServiceMappingsFactory', () => ({}));

import endReading from '../../measurement-tracking/src/contexts/TrackedMeasurementsContext/endReading';
import { utilities } from '@cornerstonejs/core';
import { annotation, display } from '@cornerstonejs/tools';
import MeasurementService from '@ohif/core/src/services/MeasurementService/MeasurementService';
import { CORNERSTONE_3D_TOOLS_SOURCE_NAME, CORNERSTONE_3D_TOOLS_SOURCE_VERSION } from './enums';
import { connectToolsToMeasurementService } from './initMeasurementService';
import { ViewportReadings } from './services/SegmentationService/ViewportReadings';

const history = utilities.HistoryMemo.DefaultHistoryMemo;
let disconnect: () => void;
let readings: ViewportReadings;
let service: MeasurementService;
let run: jest.Mock;
const trackingContext = { StudyInstanceUID: 'study', SeriesInstanceUIDs: ['ct', 'pet'] };
const sr = {
  displaySetInstanceUID: 'report',
  instance: { SOPInstanceUID: 'v1' },
  isHydrated: false,
};

function row(annotationUID: string, collectionId = 'default', series = 'ct') {
  const record = {
    annotationUID,
    collectionId,
    metadata: { FrameOfReferenceUID: 'frame', toolName: 'Length', SeriesInstanceUID: series },
    data: {
      label: annotationUID,
      handles: {
        points: [
          [0, 0, 0],
          [1, 1, 1],
        ],
      },
    },
  };
  annotation.state.addAnnotation(record as never);
  expect(service.getMeasurement(annotationUID)?.uid).toBe(annotationUID);
  return record;
}

beforeEach(() => {
  sr.instance.SOPInstanceUID = 'v1';
  sr.isHydrated = false;
  service = new MeasurementService();
  const source = service.createSource(
    CORNERSTONE_3D_TOOLS_SOURCE_NAME,
    CORNERSTONE_3D_TOOLS_SOURCE_VERSION
  );
  service.addMapping(
    source,
    'Length',
    {},
    () => ({}),
    ({ annotation: record }) => ({
      uid: record.annotationUID,
      toolName: 'Length',
      referenceStudyUID: 'study',
      referenceSeriesUID: record.metadata.SeriesInstanceUID,
      isLocked: !!record.isLocked,
      isVisible: record.isVisible,
      label: record.data.label,
    })
  );
  run = jest.fn();
  const services = {
    measurementService: service,
    cornerstoneViewportService: { getRenderingEngine: () => undefined },
    displaySetService: { getDisplaySetByUID: () => undefined },
    customizationService: { getCustomization: () => undefined },
  };
  readings = new ViewportReadings({ services } as never);
  disconnect = connectToolsToMeasurementService({
    servicesManager: { services: { ...services, segmentationService: { readings } } },
    commandsManager: { run },
  } as never);
});

afterEach(() => {
  disconnect();
  readings.clear();
  annotation.state.removeAllAnnotations();
});

it('removes a row without cancelling a drawing in the active pane', () => {
  const record = row('selected');
  service.remove('selected');
  expect(run).not.toHaveBeenCalledWith('cancelMeasurement');
  expect(annotation.state.getAnnotation('selected')).toBeUndefined();
  expect(history.undo()).toBe(true);
  expect(annotation.state.getAnnotation('selected')).toBe(record);
});

it('restores the same report revision as a view, without asking to track it again', () => {
  const id = readings.acceptReport(sr as never, true);
  const original = row('report-line', id);
  expect(sr.isHydrated).toBe(true);
  const prompt = jest.fn();
  service.subscribe(service.EVENTS.MEASUREMENT_ADDED, prompt);
  expect(service.remove('report-line')).toBe(false);
  service.toggleVisibilityMeasurement('report-line', false);
  service.toggleLockMeasurement('report-line');
  expect(service.getMeasurement('report-line')).toMatchObject({
    isVisible: false,
    isLocked: false,
  });
  service.clearMeasurements(undefined, { trackingContext });
  expect(sr.isHydrated).toBe(false);
  expect(history.undo()).toBe(true);
  expect(sr.isHydrated).toBe(true);
  expect(annotation.state.getAnnotation('report-line')).toBe(original);
  expect(service.canChange('report-line')).toBe(false);
  expect(service.getMeasurement('report-line')).toMatchObject({
    isVisible: false,
    isLocked: false,
  });
  expect(prompt).not.toHaveBeenCalled();
  expect(history.redo()).toBe(true);
  expect(sr.isHydrated).toBe(false);
  sr.instance.SOPInstanceUID = 'v2';
  expect(history.undo()).toBe(true);
  expect(sr.isHydrated).toBe(false);
});

it('leaves locks in place for ordinary row removal and bulk delete', () => {
  row('locked');
  service.toggleLockMeasurement('locked');
  service.toggleVisibilityMeasurement('locked', false);
  expect(display.inspect({ annotationUID: 'locked' })).toMatchObject({ locked: true, eye: false });
  expect(service.remove('locked')).toBe(false);
  service.removeMany(['locked']);
  service.clearMeasurements();
  expect(service.getMeasurement('locked')).toMatchObject({ isLocked: true });
});

it('clears user locks with the reading in a single undo step and respects sign-off', () => {
  const original = row('locked');
  row('mine', 'default', 'pet');
  row('signed');
  display.setReadOnly({ annotationUID: 'signed' }, true);
  service.toggleLockMeasurement('locked');
  endReading(service, trackingContext);
  expect(service.getMeasurements().map(record => record.uid)).toEqual(['signed']);
  expect(history.undo()).toBe(true);
  expect(annotation.state.getAnnotation('locked')).toBe(original);
  expect(service.getMeasurement('locked')).toMatchObject({ isLocked: true });
  expect(service.getMeasurement('mine')).toBeDefined();
  expect(run).toHaveBeenLastCalledWith('restoreTrackedSeries', trackingContext);
  expect(history.redo()).toBe(true);
  expect(run).toHaveBeenLastCalledWith('clearTrackedSeries', trackingContext);
  expect(service.getMeasurements().map(record => record.uid)).toEqual(['signed']);
});

it('does not let an untrack undo change a replacement with the same UID', () => {
  row('same');
  service.clearMeasurements(undefined, { trackingContext });
  const replacement = row('same');
  expect(history.undo()).toBe(false);
  expect(annotation.state.getAnnotation('same')).toBe(replacement);
  expect(run).not.toHaveBeenCalled();
});
