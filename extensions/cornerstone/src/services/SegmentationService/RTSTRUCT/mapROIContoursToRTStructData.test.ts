import { mapROIContoursToRTStructData } from './mapROIContoursToRTStructData';

const roi = (ROINumber: number) => ({
  ROINumber,
  ROIName: `ROI ${ROINumber}`,
  colorArray: [ROINumber, 0, 0],
  contourPoints: [],
});

describe('mapROIContoursToRTStructData', () => {
  it('uses the ROI number as the segment index', () => {
    const result = mapROIContoursToRTStructData({ ROIContours: [roi(1), roi(3)] }, 'uid');
    expect(result.map(({ segmentIndex }) => segmentIndex)).toEqual([1, 3]);
  });

  it('shifts every segment up by one when an ROI number is 0, since index 0 is the background', () => {
    const result = mapROIContoursToRTStructData({ ROIContours: [roi(0), roi(1), roi(2)] }, 'uid');
    expect(result.map(({ segmentIndex }) => segmentIndex)).toEqual([1, 2, 3]);
    expect(result[0].geometryId).toBe('uid:ROI 0:segmentIndex-1');
  });

  it('numbers the segments by order when an ROI number is too large for a color table', () => {
    const result = mapROIContoursToRTStructData({ ROIContours: [roi(5), roi(1000000)] }, 'uid');
    expect(result.map(({ segmentIndex }) => segmentIndex)).toEqual([1, 2]);
  });
});
