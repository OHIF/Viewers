import CircleROI from './CircleROI';
import EllipticalROI from './EllipticalROI';
import RectangleROI from './RectangleROI';

jest.mock('./utils/getIsLocked', () => ({ getIsLocked: () => false }));
jest.mock('./utils/getIsVisible', () => ({ getIsVisible: () => true }));
jest.mock('./utils/getSOPInstanceAttributes', () => ({
  __esModule: true,
  default: () => ({
    SOPInstanceUID: '1.2.3.1.1',
    SeriesInstanceUID: '1.2.3.1',
    StudyInstanceUID: '1.2.3',
    frameNumber: 1,
  }),
}));

const displaySet = {
  displaySetInstanceUID: 'display-set-1',
  SeriesNumber: 4,
  instances: [{ SOPInstanceUID: '1.2.3.1.1', InstanceNumber: 12 }],
};

const displaySetService = {
  getDisplaySetForSOPInstanceUID: () => displaySet,
  getDisplaySetsForSeries: () => [displaySet],
};

const imageId = 'wadors:/studies/1.2.3/series/1.2.3.1/instances/1.2.3.1.1/frames/1';

/** The report of a ROI with the given statistics of one image. */
const getReport = (mapping, toolName, targetStats) => {
  const annotation = {
    annotationUID: 'annotation-1',
    metadata: { toolName, referencedImageId: imageId, FrameOfReferenceUID: '1.2.3.9' },
    data: {
      label: 'Lesion',
      handles: {
        points: [
          [1, 2, 3],
          [4, 5, 6],
        ],
      },
      cachedStats: { [`imageId:${imageId}`]: targetStats },
    },
  };

  const measurement = mapping.toMeasurement(
    { annotation },
    displaySetService,
    undefined,
    () => 'value_type::roi',
    undefined
  );

  return measurement.getReport();
};

/** The statistics as an object of column name to value. */
const byColumn = ({ columns, values }) =>
  Object.fromEntries(columns.map((column, index) => [column, values[index]]));

const stats = { area: 78.5, areaUnit: 'mm²', mean: 310.2, max: 512, stdDev: 20.4 };

/** The statistics that cornerstone3D holds when it has not calculated them. */
const notCalculated = [
  [
    'before the first calculation',
    { Modality: null, area: null, max: null, mean: null, stdDev: null, areaUnit: null },
  ],
  ['when a handle is outside the image', { Modality: 'CT' }],
  ['when no pixel is in the region', { ...stats, mean: NaN, Modality: 'CT', modalityUnit: 'HU' }],
];

describe.each([
  ['EllipticalROI', EllipticalROI, { max: 'max', mean: 'mean', stdDev: 'std' }],
  ['CircleROI', CircleROI, { max: 'max', mean: 'mean', stdDev: 'std' }],
])('%s report', (toolName, mapping, names) => {
  it('names the statistics with the unit of the pixel values', () => {
    const report = getReport(mapping, toolName, { ...stats, Modality: 'CT', modalityUnit: 'HU' });

    expect(byColumn(report)).toMatchObject({
      [`${names.max} (HU)`]: 512,
      [`${names.mean} (HU)`]: 310.2,
      [`${names.stdDev} (HU)`]: 20.4,
      Area: 78.5,
      Unit: 'mm²',
    });
  });

  // cornerstone3D gives a unit to the pixel values of CT and PT only. The unit
  // of every other modality is ''.
  it('has the statistics of an image whose pixel values have no unit', () => {
    const report = getReport(mapping, toolName, { ...stats, Modality: 'MR', modalityUnit: '' });

    expect(byColumn(report)).toMatchObject({
      [names.max]: 512,
      [names.mean]: 310.2,
      [names.stdDev]: 20.4,
      Area: 78.5,
      Unit: 'mm²',
    });
  });

  it('has the statistics of a region whose mean and maximum are 0', () => {
    const report = getReport(mapping, toolName, {
      ...stats,
      mean: 0,
      max: 0,
      stdDev: 0,
      Modality: 'PT',
      modalityUnit: 'SUV',
    });

    expect(byColumn(report)).toMatchObject({
      [`${names.max} (SUV)`]: 0,
      [`${names.mean} (SUV)`]: 0,
      [`${names.stdDev} (SUV)`]: 0,
      Area: 78.5,
    });
  });

  it.each(notCalculated)('has no statistics %s', (_name, targetStats) => {
    const report = getReport(mapping, toolName, targetStats);

    expect(report.columns).toEqual(['AnnotationType', 'FrameOfReferenceUID', 'points']);
  });
});

describe('RectangleROI report', () => {
  it('has the statistics and the unit of the pixel values', () => {
    const report = getReport(RectangleROI, 'RectangleROI', {
      ...stats,
      Modality: 'CT',
      modalityUnit: 'HU',
    });

    expect(byColumn(report)).toMatchObject({
      Maximum: 512,
      Mean: 310.2,
      'Std Dev': 20.4,
      'Pixel Unit': 'HU',
      Area: 78.5,
      Unit: 'mm²',
    });
  });

  it('has the statistics of an image whose pixel values have no unit', () => {
    const report = getReport(RectangleROI, 'RectangleROI', {
      ...stats,
      Modality: 'MR',
      modalityUnit: '',
    });

    expect(byColumn(report)).toMatchObject({
      Maximum: 512,
      Mean: 310.2,
      'Std Dev': 20.4,
      'Pixel Unit': '',
      Area: 78.5,
      Unit: 'mm²',
    });
  });

  it('has the statistics of a region whose mean and maximum are 0', () => {
    const report = getReport(RectangleROI, 'RectangleROI', {
      ...stats,
      mean: 0,
      max: 0,
      stdDev: 0,
      Modality: 'PT',
      modalityUnit: 'SUV',
    });

    expect(byColumn(report)).toMatchObject({ Maximum: 0, Mean: 0, 'Std Dev': 0, Area: 78.5 });
  });

  it.each(notCalculated)('has no statistics %s', (_name, targetStats) => {
    const report = getReport(RectangleROI, 'RectangleROI', targetStats);

    expect(report.columns).toEqual(['AnnotationType', 'FrameOfReferenceUID', 'points']);
  });
});
