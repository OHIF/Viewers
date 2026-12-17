import PlanarFreehandROI from './PlanarFreehandROI';

jest.mock('./utils/getIsLocked', () => ({ getIsLocked: () => false }));
jest.mock('./utils/getIsVisible', () => ({ getIsVisible: () => true }));
jest.mock('./utils/getSOPInstanceAttributes', () => ({
  __esModule: true,
  default: () => ({
    SOPInstanceUID: 'sop-1',
    SeriesInstanceUID: 'series-1',
    StudyInstanceUID: 'study-1',
    frameNumber: 1,
  }),
}));

describe('PlanarFreehandROI.toMeasurement', () => {
  const displaySet = {
    displaySetInstanceUID: 'ds-1',
    SeriesNumber: 2,
    instances: [{ SOPInstanceUID: 'sop-1', InstanceNumber: 91 }],
  };
  const displaySetService = {
    getDisplaySetForSOPInstanceUID: () => displaySet,
    getDisplaySetsForSeries: () => [displaySet],
  };

  const toMeasurement = (cachedStats, closed = true) =>
    PlanarFreehandROI.toMeasurement(
      {
        annotation: {
          annotationUID: 'uid-1',
          metadata: { toolName: 'PlanarFreehandROI', referencedImageId: 'image-1' },
          data: {
            contour: { polyline: [], closed },
            handles: { textBox: {} },
            cachedStats,
          },
        },
      },
      displaySetService,
      {},
      () => 'polyline',
      {}
    );

  it('shows length without area or NaN max for an open Freehand ROI', () => {
    const { displayText } = toMeasurement(
      {
        'imageId:image-1': {
          Modality: 'CT',
          length: 91.32,
          modalityUnit: 'HU',
          unit: 'mm',
        },
      },
      false
    );

    expect(displayText.primary).toEqual(['91.3 mm']);
    expect(displayText.secondary).toEqual(['S: 2 I: 91']);
  });

  it('formats open Freehand ROI length cleanly when unit is missing', () => {
    const { displayText } = toMeasurement(
      {
        'imageId:image-1': {
          Modality: 'MR',
          length: 45.67,
          modalityUnit: '',
        },
      },
      false
    );

    expect(displayText.primary).toEqual(['45.7']);
    expect(displayText.secondary).toEqual(['S: 2 I: 91']);
  });

  it('shows area and max for a closed Freehand ROI', () => {
    const { displayText } = toMeasurement({
      'imageId:image-1': {
        Modality: 'CT',
        area: 245.8,
        areaUnit: 'mm²',
        max: 133,
        modalityUnit: 'HU',
      },
    });

    expect(displayText.primary).toEqual(['246 mm²', 'Max: 133 HU']);
    expect(displayText.secondary).toEqual(['S: 2 I: 91']);
  });

  it('supports multi-channel array max values for a closed Freehand ROI', () => {
    const { displayText } = toMeasurement({
      'imageId:image-1': {
        Modality: 'US',
        area: 12.5,
        areaUnit: 'mm²',
        max: [210, 150, 90],
        modalityUnit: '',
      },
    });

    expect(displayText.primary).toEqual(['12.5 mm²', 'Max: 210, 150, 90.0 ']);
    expect(displayText.secondary).toEqual(['S: 2 I: 91']);
  });

  it('preserves valid zero area and max values for a closed Freehand ROI', () => {
    const { displayText } = toMeasurement({
      'imageId:image-1': {
        Modality: 'CT',
        area: 0,
        areaUnit: 'mm²',
        max: 0,
        modalityUnit: 'HU',
      },
    });

    expect(displayText.primary).toEqual(['0 mm²', 'Max: 0 HU']);
    expect(displayText.secondary).toEqual(['S: 2 I: 91']);
  });

  it('omits primary lines when stats are not yet calculated or unavailable', () => {
    const placeholderResult = toMeasurement({
      'imageId:image-1': {
        Modality: null,
        area: null,
        max: null,
        mean: null,
        stdDev: null,
        areaUnit: null,
        unit: null,
      },
    });

    expect(placeholderResult.displayText.primary).toEqual([]);
    expect(placeholderResult.displayText.secondary).toEqual(['S: 2 I: 91']);

    const outsideImageResult = toMeasurement({
      'imageId:image-1': {
        Modality: 'CT',
      },
    });

    expect(outsideImageResult.displayText.primary).toEqual([]);
    expect(outsideImageResult.displayText.secondary).toEqual(['S: 2 I: 91']);
  });
});
