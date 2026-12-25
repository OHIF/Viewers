import PlanarFreehandROI from './PlanarFreehandROI';
import SplineROI from './SplineROI';
import measurementsCustomization from '../../customizations/measurementsCustomization';

jest.mock('@ohif/core', () => ({
  utils: { roundNumber: jest.fn(value => value) },
}));

jest.mock('@cornerstonejs/core', () => ({
  metaData: {
    get: jest.fn(() => ({
      SOPInstanceUID: 'image',
      SeriesInstanceUID: 'series',
      StudyInstanceUID: 'study',
    })),
  },
}));

jest.mock('@cornerstonejs/tools', () => ({}));
jest.mock('./utils/getIsLocked', () => ({ getIsLocked: () => false }));
jest.mock('./utils/getIsVisible', () => ({ getIsVisible: () => true }));

const displaySet = {
  displaySetInstanceUID: 'display-set',
  SeriesNumber: 1,
  instances: [{ SOPInstanceUID: 'image', InstanceNumber: 1 }],
};

const displaySetService = {
  getDisplaySetForSOPInstanceUID: () => displaySet,
  getDisplaySetsForSeries: () => [displaySet],
};

const customizationService = {
  getCustomization: (name: string) => measurementsCustomization[name],
};

function getReport(mapping, toolName: string) {
  const annotation = {
    annotationUID: 'contour',
    metadata: { toolName, referencedImageId: 'slice' },
    data: {
      contour: { polyline: [[1, 2, 3]] },
      handles: {},
      cachedStats: {
        'imageId:slice': {
          area: 1156,
          areaUnit: 'mm²',
          // PlanarFreehandROI keeps the length unit of an open contour here.
          unit: 'mm',
          mean: 40,
          max: 120,
          stdDev: 12,
          modalityUnit: 'HU',
        },
      },
    },
  };

  const measurement = mapping.toMeasurement(
    { annotation },
    displaySetService,
    undefined,
    () => 'polyline',
    customizationService
  );

  return measurement.getReport();
}

describe('area unit in the CSV report', () => {
  it.each([
    ['PlanarFreehandROI', PlanarFreehandROI],
    ['SplineROI', SplineROI],
  ])('reports the area unit for %s', (toolName, mapping) => {
    const { columns, values } = getReport(mapping, toolName as string);

    expect(values[columns.indexOf('Area')]).toBe(1156);
    expect(values[columns.indexOf('Unit')]).toBe('mm²');
  });
});
