import RectangleROI from './RectangleROI';

jest.mock('./utils/getIsLocked', () => ({ getIsLocked: jest.fn(() => false) }));
jest.mock('./utils/getIsVisible', () => ({ getIsVisible: jest.fn(() => true) }));

jest.mock('./utils/getSOPInstanceAttributes', () => ({
  __esModule: true,
  default: jest.fn(() => ({
    SOPInstanceUID: 'sop-1',
    SeriesInstanceUID: 'series-1',
    StudyInstanceUID: 'study-1',
    frameNumber: 1,
  })),
}));

const imageId = 'wadors:https://example.com/frames/1';
const targetId = `imageId:${imageId}`;

const displaySet = {
  displaySetInstanceUID: 'ds-1',
  SeriesNumber: 2,
  isMultiFrame: false,
  instances: [{ SOPInstanceUID: 'sop-1', InstanceNumber: 55 }],
};

const displaySetService = {
  getDisplaySetForSOPInstanceUID: jest.fn(() => displaySet),
  getDisplaySetsForSeries: jest.fn(() => [displaySet]),
};

function toMeasurement(cachedStats) {
  const annotation = {
    annotationUID: 'annotation-1',
    metadata: {
      toolName: 'RectangleROI',
      referencedImageId: imageId,
      FrameOfReferenceUID: 'for-1',
    },
    data: {
      label: 'Lesion',
      handles: { points: [], textBox: {} },
      cachedStats,
    },
  };
  return RectangleROI.toMeasurement(
    { annotation },
    displaySetService,
    undefined,
    () => 'value_type::polyline',
    undefined
  );
}

describe('RectangleROI.toMeasurement displayText', () => {
  it('shows no area for an SR region whose stats are not computed yet', () => {
    /** What the adapters seed for an SR region that has no Area value. */
    const measurement = toMeasurement({ [targetId]: { area: 0, modalityUnit: '' } });

    expect(measurement.displayText).toEqual({
      primary: [],
      secondary: ['S: 2 I: 55'],
    });
  });

  it('shows the area and max once the stats are computed', () => {
    const measurement = toMeasurement({
      [targetId]: {
        area: 762.1,
        areaUnit: 'mm²',
        max: 254,
        mean: -293,
        stdDev: 360,
        modalityUnit: 'HU',
      },
    });

    expect(measurement.displayText.primary).toEqual(['762 mm²', 'Max: 254 HU']);
  });
});
