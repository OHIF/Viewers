import LivewireContour from './LivewireContour';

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

describe('LivewireContour CSV report', () => {
  function getReport(cachedStats: Record<string, { area: number; areaUnit: string }>) {
    const annotation = {
      annotationUID: 'contour',
      metadata: { toolName: 'LivewireContour', referencedImageId: 'slice' },
      data: {
        contour: { polyline: [[1, 2, 3]] },
        handles: {},
        cachedStats,
      },
    };
    const displaySetService = {
      getDisplaySetForSOPInstanceUID: () => ({
        displaySetInstanceUID: 'display-set',
        instances: [{ SOPInstanceUID: 'image' }],
      }),
    };
    const measurement = LivewireContour.toMeasurement(
      { annotation },
      displaySetService,
      undefined,
      () => 'polyline',
      undefined
    );
    return measurement.getReport();
  }

  it.each([1156, 0])('includes a cached area of %s with its unit', area => {
    const { columns, values } = getReport({
      'imageId:other-slice': { area: 99, areaUnit: 'px²' },
      'imageId:slice': { area, areaUnit: 'mm²' },
    });

    expect(values[columns.indexOf('Area')]).toBe(area);
    expect(values[columns.indexOf('Unit')]).toBe('mm²');
  });

  it('keeps the existing report fields when the area has not been calculated', () => {
    expect(getReport({})).toEqual({
      columns: ['AnnotationType', 'points'],
      values: ['Cornerstone:Livewire', '1 2 3'],
    });
  });
});
