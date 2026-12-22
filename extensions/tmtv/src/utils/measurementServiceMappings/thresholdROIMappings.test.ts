const mockResults = new Map<string, unknown[]>();

jest.mock('@cornerstonejs/tools', () => ({
  annotation: {
    get: (annotationUID: string) =>
      mockResults.has(annotationUID)
        ? { getMeasurements: () => mockResults.get(annotationUID) }
        : undefined,
  },
}));

// The helpers of the Cornerstone extension that the mapping uses, as the extension exports them.
jest.mock('@ohif/extension-cornerstone', () => ({
  ...jest.requireActual(
    '../../../../cornerstone/src/utils/measurementServiceMappings/createMeasurementMapping'
  ),
  ...jest.requireActual('../../../../cornerstone/src/utils/measurementServiceMappings/roiSpec'),
}));

import { displaySetRegistry, metaData } from '@cornerstonejs/core';
import { MeasurementService } from '@ohif/core';
import { getAnnotationDisplaySet as getAnnotationSource } from '@ohif/extension-cornerstone';
import { createThresholdROIMappings } from './thresholdROIMappings';

function toThresholdROIMeasurement(
  detail: { annotation: ReturnType<typeof thresholdROI> },
  catalog: AppTypes.DisplaySetService
) {
  return createThresholdROIMappings(catalog)[0].toMeasurement(detail);
}

const PT_VOLUME_ID = 'cornerstoneStreamingImageVolume:pt';

const ptDisplaySet = {
  displaySetInstanceUID: 'pt',
  SeriesInstanceUID: 'series.pt',
  StudyInstanceUID: 'study',
  SeriesNumber: 3,
  FrameOfReferenceUID: 'frame',
  isReconstructable: true,
  instances: [{ SOPInstanceUID: 'sop.pt.7', InstanceNumber: 7 }],
};
const ctDisplaySet = {
  displaySetInstanceUID: 'ct',
  SeriesInstanceUID: 'series.ct',
  StudyInstanceUID: 'study',
  SeriesNumber: 2,
  FrameOfReferenceUID: 'frame',
  isReconstructable: true,
  instances: [],
};

const displaySetService = {
  getDisplaySetByUID: (id: string) => ({ pt: ptDisplaySet, ct: ctDisplaySet })[id],
  getDisplaySetForSOPInstanceUID: (sop: string) => (sop === 'sop.pt.7' ? ptDisplaySet : undefined),
} as unknown as AppTypes.DisplaySetService;

const instances = {
  'wadors:pt/7': {
    SOPInstanceUID: 'sop.pt.7',
    SeriesInstanceUID: 'series.pt',
    StudyInstanceUID: 'study',
    Modality: 'PT',
  },
};

function thresholdROI(metadata: Record<string, unknown>) {
  return {
    annotationUID: 'roi',
    metadata: {
      toolName: 'RectangleROIStartEndThreshold',
      FrameOfReferenceUID: 'frame',
      ...metadata,
    },
    data: {
      label: 'Lesion',
      handles: { points: [[0, 0, 0]], textBox: {} },
      cachedStats: {},
    },
  } as never;
}

beforeAll(() => {
  metaData.addProvider((type: string, imageId: string) =>
    type === 'instance' ? instances[imageId] : undefined
  );
});

afterEach(() => displaySetRegistry.remove('pt'));

beforeEach(() => {
  mockResults.clear();
});

describe('the source of a threshold ROI', () => {
  it('is the display set it names, so an ROI on a reformatted PET with no image finds it', () => {
    // The CT, which shares the frame of reference, is the first display set of the catalog.
    const source = getAnnotationSource(
      thresholdROI({ displaySetId: 'pt' }) as never,
      displaySetService
    );
    expect(source.displaySet).toBe(ptDisplaySet);
    expect(source.SOPInstanceUID).toBeUndefined();
    expect(source.SeriesInstanceUID).toBe('series.pt');
  });

  it('is the display set it names, before the one that holds its image', () => {
    const source = getAnnotationSource(
      thresholdROI({ displaySetId: 'ct', referencedImageId: 'wadors:pt/7' }) as never,
      displaySetService
    );
    expect(source.displaySet).toBe(ctDisplaySet);
    expect(source.SeriesInstanceUID).toBe('series.ct');
    expect(source.SOPInstanceUID).toBeUndefined();
  });

  it('is the display set of its image when it names none', () => {
    const source = getAnnotationSource(
      thresholdROI({ referencedImageId: 'wadors:pt/7' }) as never,
      displaySetService
    );
    expect(source.displaySet).toBe(ptDisplaySet);
    expect(source.SOPInstanceUID).toBe('sop.pt.7');
  });

  it('is the display set of its volume when it has neither', () => {
    displaySetRegistry.add('pt', { volumeId: PT_VOLUME_ID });
    const source = getAnnotationSource(
      thresholdROI({ volumeId: PT_VOLUME_ID }) as never,
      displaySetService
    );
    expect(source.displaySet).toBe(ptDisplaySet);
  });
});

describe('the measurement of a threshold ROI', () => {
  it('reads the results Cornerstone measured over the slices', () => {
    mockResults.set('roi', [
      {
        toolName: 'RectangleROIStartEndThreshold',
        targetId: `volumeId:${PT_VOLUME_ID}`,
        area: 123.456,
        areaUnit: 'mm²',
        max: 9.876,
        mean: 3.2,
        stdDev: 1.1,
        modalityUnit: 'SUV',
      },
    ]);
    const measurement = toThresholdROIMeasurement(
      { annotation: thresholdROI({ displaySetId: 'pt', volumeId: PT_VOLUME_ID }) },
      displaySetService
    );

    expect(measurement).toMatchObject({
      uid: 'roi',
      toolName: 'RectangleROIStartEndThreshold',
      displaySetInstanceUID: 'pt',
      referenceSeriesUID: 'series.pt',
      referenceStudyUID: 'study',
      label: 'Lesion',
      type: MeasurementService.VALUE_TYPES.ROI_THRESHOLD_MANUAL,
      // OHIF rounds to three significant digits
      displayText: { primary: ['123 mm²', 'Max: 9.88 SUV'], secondary: ['S: 3'] },
    });
    const report = (measurement.getReport as () => { columns: string[]; values: unknown[] })();
    expect(report.columns).toEqual([
      'AnnotationType',
      'max (SUV)',
      'mean (SUV)',
      'std (SUV)',
      'Area',
      'Unit',
      'FrameOfReferenceUID',
      'points',
    ]);
    expect(report.values[0]).toBe('Cornerstone:RectangleROIStartEndThreshold');
  });

  it('has no lines until the tool has measured it', () => {
    const measurement = toThresholdROIMeasurement(
      { annotation: thresholdROI({ displaySetId: 'pt' }) },
      displaySetService
    );
    expect((measurement.displayText as { primary: string[] }).primary).toEqual([]);
  });

  it('throws when no display set shows the annotation, so the service lists it as unmapped', () => {
    expect(() =>
      toThresholdROIMeasurement(
        { annotation: thresholdROI({ FrameOfReferenceUID: 'another frame' }) },
        displaySetService
      )
    ).toThrow('No display set shows RectangleROIStartEndThreshold roi');
  });

  it('maps both threshold ROIs as manual ROI thresholds that never write back', () => {
    const mappings = createThresholdROIMappings(displaySetService);
    expect(mappings.map(mapping => mapping.toolName)).toEqual([
      'RectangleROIStartEndThreshold',
      'CircleROIStartEndThreshold',
    ]);
    for (const mapping of mappings) {
      expect(mapping.matchingCriteria).toEqual([
        { valueType: MeasurementService.VALUE_TYPES.ROI_THRESHOLD_MANUAL },
      ]);
      expect(mapping.toAnnotation()).toBeUndefined();
    }
  });
});
