/**
 * The measurement service on the real Cornerstone 6 annotation store. Only
 * OHIF services are stand-ins; no viewport is mounted.
 */
import { eventTarget, metaData, triggerEvent, utilities as csUtils } from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  collections,
  Enums as csToolsEnums,
  LengthTool,
  ProbeTool,
  RectangleROITool,
  SegmentBidirectionalTool,
  state as toolsState,
  type Types as cstTypes,
} from '@cornerstonejs/tools';
import { MeasurementService } from '@ohif/core';

import { connectToolsToMeasurementService } from './initMeasurementService';
import { isMeasurementRecord } from './utils/measurementServiceMappings/cornerstoneMeasurementProvider';
import { getOutdatedMark, markOutdated, settleOutdated } from './utils/outdatedBidirectionals';

const mockCalibration = jest.fn((..._args: unknown[]) => Promise.resolve(true));
jest.mock('./tools/CalibrationLineTool', () => ({
  onCompletedCalibrationLine: (...args) => mockCalibration(...args),
}));
jest.mock('./initCornerstoneTools', () => ({
  toolNames: { CalibrationLine: 'CalibrationLine', PlanarFreehandROI: 'PlanarFreehandROI' },
}));

const FRAME_OF_REFERENCE = 'FOR-1';
const history = csUtils.HistoryMemo.DefaultHistoryMemo;

function metadataProvider(type: string, imageId: string) {
  if (type === 'instance' && typeof imageId === 'string' && imageId.startsWith('pet:')) {
    return { SOPInstanceUID: 'pet-sop', SeriesInstanceUID: 'pt-series', Modality: 'PT' };
  }
  if (typeof imageId !== 'string' || !imageId.startsWith('ref:')) {
    return undefined;
  }
  const index = Number(imageId.split(':')[1]);
  switch (type) {
    case 'instance':
      return {
        SOPInstanceUID: `sop-${index}`,
        SeriesInstanceUID: 'ct-series',
        StudyInstanceUID: 'study-1',
        Modality: 'CT',
      };
    case 'imagePlaneModule':
      return {
        rows: 4,
        columns: 4,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, index],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        frameOfReferenceUID: FRAME_OF_REFERENCE,
      };
    case 'generalSeriesModule':
      return { modality: 'CT', seriesInstanceUID: 'ct-series' };
    default:
      return undefined;
  }
}

const ctDisplaySet = {
  displaySetInstanceUID: 'ct-1',
  SeriesInstanceUID: 'ct-series',
  StudyInstanceUID: 'study-1',
  SeriesNumber: 3,
  FrameOfReferenceUID: FRAME_OF_REFERENCE,
  instances: [0, 1, 2].map(index => ({
    SOPInstanceUID: `sop-${index}`,
    InstanceNumber: index + 1,
  })),
};

let unique = 0;
const nextId = () => `m-${++unique}`;

function lengthRecord(uid = nextId(), toolName = 'Length'): cstTypes.Annotation {
  return {
    annotationUID: uid,
    metadata: {
      toolName,
      FrameOfReferenceUID: FRAME_OF_REFERENCE,
      referencedImageId: 'ref:1',
    },
    data: {
      label: 'Original',
      handles: {
        points: [
          [0, 0, 1],
          [2, 2, 1],
        ],
      },
      cachedStats: { 'imageId:ref:1': { length: 2.828, unit: 'mm' } },
    },
  } as cstTypes.Annotation;
}

let service: MeasurementService;
let commandsManager: { run: jest.Mock };
let events: Array<[string, any]>;
let renders: jest.Mock;

beforeAll(() => {
  metaData.addProvider(metadataProvider, 10000);
  addTool(LengthTool);
  addTool(ProbeTool);
  addTool(RectangleROITool);
  addTool(SegmentBidirectionalTool);
  service = new MeasurementService();
  commandsManager = { run: jest.fn() };
  renders = jest.fn();
  const servicesManager = {
    services: {
      measurementService: service,
      displaySetService: {
        getDisplaySetByUID: (uid: string) => (uid === 'ct-1' ? ctDisplaySet : undefined),
        getDisplaySetForSOPInstanceUID: (sop: string) =>
          ctDisplaySet.instances.some(instance => instance.SOPInstanceUID === sop)
            ? ctDisplaySet
            : undefined,
        getDisplaySetsForSeries: (series: string) => (series === 'ct-series' ? [ctDisplaySet] : []),
      },
      cornerstoneViewportService: {
        getCornerstoneViewport: () => null,
        getRenderingEngine: () => ({ render: renders }),
      },
      customizationService: { getCustomization: () => undefined },
    },
  } as unknown as AppTypes.ServicesManager;
  connectToolsToMeasurementService({
    servicesManager,
    commandsManager: commandsManager as unknown as AppTypes.CommandsManager,
  });
});

let subscriptions: Array<{ unsubscribe: () => void }> = [];

beforeEach(() => {
  events = [];
  subscriptions = Object.values(MeasurementService.EVENTS).map(name =>
    service.subscribe(name, payload => events.push([name, payload]))
  );
  commandsManager.run.mockClear();
});

afterEach(() => {
  subscriptions.forEach(subscription => subscription.unsubscribe());
  service.onModeExit();
  annotation.state.removeAllAnnotations();
  history.clear();
});

const eventNames = () => events.map(([name]) => name);

describe('reading the Cornerstone store', () => {
  it('maps a stored Length with its native state and its current result', () => {
    const record = lengthRecord();
    annotation.state.addAnnotation(record, { collectionId: 'default' });

    // An add without a pane is an import: it arrives complete.
    expect(events).toEqual([
      [
        MeasurementService.EVENTS.RAW_MEASUREMENT_ADDED,
        expect.objectContaining({
          measurement: expect.objectContaining({ uid: record.annotationUID }),
        }),
      ],
    ]);

    const measurement = service.getMeasurement(record.annotationUID);
    expect(measurement).toMatchObject({
      uid: record.annotationUID,
      toolName: 'Length',
      label: 'Original',
      collectionId: 'default',
      isLocked: false,
      isReadOnly: false,
      isVisible: true,
      isSelected: false,
      isDirty: false,
      SOPInstanceUID: 'sop-1',
      referenceSeriesUID: 'ct-series',
      referenceStudyUID: 'study-1',
      displaySetInstanceUID: 'ct-1',
      displayText: { primary: ['2.83 mm'], secondary: ['S: 3 I: 2'] },
    });
    expect(measurement.results).toEqual([
      { toolName: 'Length', targetId: 'imageId:ref:1', length: 2.828, unit: 'mm' },
    ]);
    expect(measurement.getReport()).toEqual({
      columns: ['AnnotationType', 'Length', 'Unit', 'FrameOfReferenceUID', 'points'],
      values: ['Cornerstone:Length', 2.828, 'mm', FRAME_OF_REFERENCE, '0 0 1;2 2 1'],
    });
  });

  it('groups a spatial finding by its source study without inventing a series or an image', () => {
    const record = lengthRecord();
    delete record.metadata.referencedImageId;
    Object.assign(record.metadata, { sourceStudyInstanceUID: 'report-study' });
    annotation.state.addAnnotation(record, { collectionId: 'default' });
    const measurement = service.getMeasurement(record.annotationUID);
    expect(measurement.referenceStudyUID).toBe('report-study');
    expect(measurement.referenceSeriesUID).toBeUndefined();
    expect(measurement.SOPInstanceUID).toBeUndefined();
    expect(measurement.displaySetInstanceUID).toBeUndefined();
    expect(measurement.displayText.secondary).toEqual([]);
  });

  it('shows the area once and the maximum of each modality of a fusion ROI', () => {
    const stats = (mean: number, max: number, modalityUnit: string) => ({
      area: 12.5,
      areaUnit: 'mm\u00B2',
      mean,
      max,
      stdDev: 1,
      modalityUnit,
    });
    const record = {
      annotationUID: nextId(),
      metadata: {
        toolName: 'RectangleROI',
        FrameOfReferenceUID: FRAME_OF_REFERENCE,
        referencedImageId: 'ref:1',
      },
      data: {
        handles: {
          points: [
            [0, 0, 1],
            [2, 0, 1],
            [0, 2, 1],
            [2, 2, 1],
          ],
        },
        cachedStats: {
          'imageId:ref:1': stats(40, 100, 'HU'),
          // A second CT target, as a volume of the same series would be.
          'imageId:ref:2': stats(41, 101, 'HU'),
          'imageId:pet:1': stats(2, 7.5, 'SUV'),
        },
      },
    } as cstTypes.Annotation;
    annotation.state.addAnnotation(record, { collectionId: 'default' });

    const measurement = service.getMeasurement(record.annotationUID);
    expect(measurement.results).toHaveLength(3);
    expect(measurement.displayText.primary).toEqual([
      '12.5 mm\u00B2',
      'Max: 100 HU',
      'Max: 7.50 SUV',
    ]);
    const { columns, values } = measurement.getReport();
    expect(columns.slice(0, 7)).toEqual([
      'AnnotationType',
      'Maximum',
      'Mean',
      'Std Dev',
      'Pixel Unit',
      'Area',
      'Unit',
    ]);
    expect(values.slice(0, 12)).toEqual([
      'Cornerstone:RectangleROI',
      100,
      40,
      1,
      12.5,
      'mm\u00B2',
      7.5,
      2,
      1,
      12.5,
      'mm\u00B2',
      FRAME_OF_REFERENCE,
    ]);
  });

  it('lists every collection, publishes a batch import per measurement, and reads hidden ones', () => {
    const shown = lengthRecord();
    const hidden = lengthRecord();
    annotation.state.addAnnotations([shown], { collectionId: 'default' });
    annotation.state.addAnnotation(hidden, { collectionId: 'sr-1', visible: false });

    expect(eventNames()).toEqual([
      MeasurementService.EVENTS.RAW_MEASUREMENT_ADDED,
      MeasurementService.EVENTS.RAW_MEASUREMENT_ADDED,
    ]);
    expect(service.getMeasurements().map(m => [m.collectionId, m.isVisible])).toEqual([
      ['default', true],
      ['sr-1', false],
    ]);
  });

  it('is no copy: an edit in Cornerstone shows on the next read', () => {
    const record = lengthRecord();
    annotation.state.addAnnotation(record, { collectionId: 'default' });

    csUtils.HistoryMemo.DefaultHistoryMemo.clear();
    annotation.state.updateAnnotationData(record.annotationUID, { label: 'Spleen' });

    expect(service.getMeasurement(record.annotationUID).label).toBe('Spleen');
    expect(eventNames()).toContain(MeasurementService.EVENTS.MEASUREMENT_UPDATED);
    expect(service.getMeasurement(record.annotationUID).isDirty).toBe(true);
  });

  it('withholds the values of a segment bidirectional from the change of its segment until it is measured again', () => {
    const { MEASUREMENT_UPDATED } = MeasurementService.EVENTS;
    const record = lengthRecord('line', SegmentBidirectionalTool.toolName);
    const measure = (length: number, width: number) =>
      (record.data.cachedStats = { 'imageId:ref:1': { length, width, unit: 'mm' } });
    measure(9.73, 7.69);
    annotation.state.addAnnotations([record, lengthRecord('other')], { collectionId: 'default' });
    annotation.selection.setAnnotationSelected('line', true);
    const before = service.getMeasurement('line');
    const other = JSON.stringify(service.getMeasurement('other'));
    expect(before.displayText).toEqual({
      primary: ['L: 9.73 mm', 'W: 7.69 mm'],
      secondary: ['S: 3 I: 2'],
    });
    events.length = 0;

    markOutdated([record]);
    // One event for the row, which reads it again. Nothing was edited.
    expect(events.map(([name, { measurement }]) => [name, measurement.uid])).toEqual([
      [MEASUREMENT_UPDATED, 'line'],
    ]);
    const outdated = service.getMeasurement('line');
    expect(outdated).toMatchObject({
      displayText: { primary: ['Segment changed', 'Select to review'], secondary: ['S: 3'] },
      results: [],
      label: 'Original',
      isSelected: true,
      isDirty: false,
      // A jump goes to where the line is.
      metadata: before.metadata,
      points: before.points,
    });
    // Neither a new read nor one from before the change gives a report.
    expect(() => outdated.getReport()).toThrow('outdated');
    expect(() => before.getReport()).toThrow('outdated');
    expect(JSON.stringify(service.getMeasurement('other'))).toBe(other);

    measure(16.6, 12.1);
    events.length = 0;
    settleOutdated(record, getOutdatedMark(record), true);
    expect(eventNames()).toEqual([MEASUREMENT_UPDATED]);
    const current = service.getMeasurement('line');
    expect(current.displayText.primary).toEqual(['L: 16.6 mm', 'W: 12.1 mm']);
    expect(current.getReport().values.slice(0, 4)).toEqual([
      'Cornerstone:SegmentBidirectional',
      16.6,
      12.1,
      'mm',
    ]);
    expect(current.isDirty).toBe(false);
  });

  it('leaves contours of segmentations, guides and non-annotation tools out', () => {
    const base = { annotationUID: 'x', metadata: { toolName: 'Length' }, data: {} };
    expect(isMeasurementRecord({ ...base, collectionId: 'default' } as never)).toBe(true);
    expect(isMeasurementRecord(base as never)).toBe(false);
    expect(
      isMeasurementRecord({
        ...base,
        collectionId: 'default',
        data: { segmentation: { segmentationId: 's', segmentIndex: 1 } },
      } as never)
    ).toBe(false);

    for (const toolName of ['Crosshairs', 'ReferenceLines', 'AdvancedMagnify']) {
      expect(
        isMeasurementRecord({
          ...base,
          collectionId: 'default',
          metadata: { toolName },
        } as never)
      ).toBe(false);
    }
    toolsState.tools.NotAFinding = { toolClass: { isAnnotation: false } as never };
    try {
      expect(
        isMeasurementRecord({
          ...base,
          collectionId: 'default',
          metadata: { toolName: 'NotAFinding' },
        } as never)
      ).toBe(false);
    } finally {
      delete toolsState.tools.NotAFinding;
    }
  });
});

describe('user edits through the service', () => {
  it('locks with undo; a locked measurement keeps its label and stays on delete', () => {
    const record = lengthRecord();
    const uid = record.annotationUID;
    annotation.state.addAnnotation(record, { collectionId: 'default' });
    events.length = 0;

    expect(service.toggleLockMeasurement(uid)).toBe(true);
    expect(annotation.get(uid).isLocked).toBe(true);
    expect(service.getMeasurement(uid).isLocked).toBe(true);
    expect(eventNames()).toContain(MeasurementService.EVENTS.MEASUREMENT_UPDATED);

    expect(service.update(uid, { label: 'Changed' })).toBe(false);
    expect(service.remove(uid)).toBe(false);
    expect(service.getMeasurement(uid)).toMatchObject({ label: 'Original', isLocked: true });

    expect(history.undo()).toBe(true);
    expect(annotation.get(uid).isLocked).toBe(false);
    expect(service.remove(uid)).toBe(true);
  });

  it('reads a lock of the collection as the lock of its measurements', () => {
    const record = lengthRecord();
    annotation.state.addAnnotation(record, { collectionId: 'reading-a' });
    events.length = 0;

    collections.get('reading-a').lock();
    try {
      expect(service.getMeasurement(record.annotationUID).isLocked).toBe(true);
      expect(
        events.some(
          ([name, payload]) =>
            name === MeasurementService.EVENTS.MEASUREMENT_UPDATED &&
            payload.measurement.uid === record.annotationUID
        )
      ).toBe(true);
      expect(service.clearMeasurements()).toEqual([]);
    } finally {
      collections.get('reading-a').unlock();
    }
  });

  it('keeps a protected import on a clear and unloads it on mode exit', () => {
    const imported = lengthRecord();
    const drawn = lengthRecord();
    annotation.state.addAnnotation(imported, { collectionId: 'sr-1', readOnly: true });
    annotation.state.addAnnotation(drawn, { collectionId: 'default' });
    events.length = 0;

    expect(service.getMeasurement(imported.annotationUID).isReadOnly).toBe(true);
    expect(service.clearMeasurements()).toEqual([drawn.annotationUID]);
    expect(eventNames()).toEqual([MeasurementService.EVENTS.MEASUREMENTS_CLEARED]);
    expect(events[0][1].measurements.map(m => m.uid)).toEqual([drawn.annotationUID]);

    history.clear();
    service.onModeExit();
    expect(annotation.state.getAnnotation(imported.annotationUID)).toBeUndefined();
    expect(service.getMeasurements()).toEqual([]);
    // Teardown records nothing to undo.
    expect(history.canUndo).toBe(false);
  });

  it('clears in one undo step that also restores the tracking context', () => {
    const first = lengthRecord();
    const second = lengthRecord();
    annotation.state.addAnnotations([first, second], { collectionId: 'default' });
    history.clear();
    const trackingContext = { StudyInstanceUID: 'study-1', SeriesInstanceUIDs: ['ct-series'] };

    expect(service.clearMeasurements(undefined, { trackingContext })).toHaveLength(2);
    expect(service.getMeasurements()).toEqual([]);
    expect(commandsManager.run).not.toHaveBeenCalled();
    events.length = 0;

    expect(history.undo()).toBe(true);
    expect(
      service
        .getMeasurements()
        .map(m => m.uid)
        .sort()
    ).toEqual([first.annotationUID, second.annotationUID].sort());
    expect(commandsManager.run).toHaveBeenCalledWith('restoreTrackedSeries', trackingContext);
    expect(
      eventNames().filter(name => name === MeasurementService.EVENTS.RAW_MEASUREMENT_ADDED)
    ).toHaveLength(2);
    expect(history.canUndo).toBe(false);

    expect(history.redo()).toBe(true);
    expect(service.getMeasurements()).toEqual([]);
    expect(commandsManager.run).toHaveBeenCalledWith('clearTrackedSeries', trackingContext);
  });

  it('sets the label and the finding as one undo step, on the annotation', () => {
    const record = lengthRecord();
    const uid = record.annotationUID;
    annotation.state.addAnnotation(record, { collectionId: 'default' });
    history.clear();
    const finding = { CodeValue: 'T-01', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Tumor' };

    expect(service.update(uid, { label: 'Liver lesion', finding })).toBe(true);
    expect(annotation.get(uid).label).toBe('Liver lesion');
    expect(annotation.state.getAnnotation(uid).data.finding).toEqual(finding);
    expect(service.getMeasurement(uid)).toMatchObject({
      label: 'Liver lesion',
      finding,
      isDirty: true,
    });

    expect(history.undo()).toBe(true);
    expect(service.getMeasurement(uid).label).toBe('Original');
    expect(service.getMeasurement(uid).finding).toBeUndefined();
    expect(history.canUndo).toBe(false);
  });

  it('hides with the shared eye of the measurement', () => {
    const record = lengthRecord();
    const uid = record.annotationUID;
    annotation.state.addAnnotation(record, { collectionId: 'default' });
    events.length = 0;

    expect(service.toggleVisibilityMeasurement(uid)).toBe(true);
    expect(annotation.get(uid).display.visible).toBe(false);
    expect(service.getMeasurement(uid).isVisible).toBe(false);
    expect(eventNames()).toContain(MeasurementService.EVENTS.MEASUREMENT_UPDATED);
  });

  it('deletes with undo, and publishes the removal and the return', () => {
    const record = lengthRecord();
    const uid = record.annotationUID;
    annotation.state.addAnnotation(record, { collectionId: 'default' });
    history.clear();
    events.length = 0;

    expect(service.remove(uid)).toBe(true);
    expect(events).toEqual([
      [MeasurementService.EVENTS.MEASUREMENT_REMOVED, expect.objectContaining({ uid })],
    ]);

    expect(history.undo()).toBe(true);
    expect(service.getMeasurement(uid)).toMatchObject({ uid, label: 'Original' });
    expect(eventNames().at(-1)).toBe(MeasurementService.EVENTS.RAW_MEASUREMENT_ADDED);
  });

  it('selects through the Cornerstone selection', () => {
    const record = lengthRecord();
    annotation.state.addAnnotation(record, { collectionId: 'default' });
    events.length = 0;

    service.setMeasurementSelected(record.annotationUID, true);
    expect(annotation.selection.isAnnotationSelected(record.annotationUID)).toBe(true);
    expect(service.getMeasurement(record.annotationUID).isSelected).toBe(true);
    expect(eventNames()).toContain(MeasurementService.EVENTS.MEASUREMENT_UPDATED);
    annotation.selection.deselectAnnotation();
  });
});

describe('drawings', () => {
  it('lists a drawing a pane started, without publishing it as added', () => {
    const record = lengthRecord();
    // A tool adds the record of a new drawing through its pane.
    annotation.state.addAnnotation(record, { collectionId: 'default' });
    events.length = 0;
    triggerEvent(eventTarget, csToolsEnums.Events.ANNOTATION_ADDED, {
      annotation: record,
      viewportId: 'left',
      renderingEngineId: 'engine',
    });

    expect(eventNames()).toEqual([MeasurementService.EVENTS.MEASUREMENT_UPDATED]);
    expect(service.getMeasurement(record.annotationUID).isDirty).toBe(false);
  });

  it('publishes a finished drawing as an added measurement and unsaved work', () => {
    const record = lengthRecord();
    annotation.state.addAnnotation(record, { collectionId: 'default' });
    events.length = 0;

    triggerEvent(eventTarget, csToolsEnums.Events.ANNOTATION_COMPLETED, { annotation: record });

    expect(eventNames()).toEqual([MeasurementService.EVENTS.MEASUREMENT_ADDED]);
    expect(service.getMeasurement(record.annotationUID).isDirty).toBe(true);
  });

  it('turns a finished calibration line into a calibration, never a measurement', async () => {
    const record = lengthRecord(nextId(), 'CalibrationLine');
    annotation.state.addAnnotation(record, { collectionId: 'default' });
    expect(service.getMeasurement(record.annotationUID)?.toolName).toBe('CalibrationLine');
    events.length = 0;

    triggerEvent(eventTarget, csToolsEnums.Events.ANNOTATION_COMPLETED, { annotation: record });
    expect(eventNames()).not.toContain(MeasurementService.EVENTS.MEASUREMENT_ADDED);
    expect(mockCalibration).toHaveBeenCalledTimes(1);

    await new Promise(resolve => setTimeout(resolve, 0));
    expect(annotation.state.getAnnotation(record.annotationUID)).toBeUndefined();
    expect(eventNames()).toContain(MeasurementService.EVENTS.MEASUREMENT_REMOVED);
    expect(renders).toHaveBeenCalled();
  });
});
