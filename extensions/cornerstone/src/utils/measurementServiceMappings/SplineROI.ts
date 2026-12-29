import { createMeasurementMapping } from './createMeasurementMapping';
import { areaLine, customizedReport } from './roiSpec';

const SplineROI = createMeasurementMapping({
  reportType: 'Cornerstone:SplineROI',
  points: annotation => annotation.data?.contour?.polyline,
  primary: ({ results }) => areaLine(results),
  report: customizedReport('SplineROI'),
});

export default SplineROI;
