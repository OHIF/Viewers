import { createMeasurementMapping, isNumber, round } from './createMeasurementMapping';
import { areaLine, customizedReport, maxLines } from './roiSpec';
import getDisplayUnit from './utils/getDisplayUnit';

/**
 * A freehand ROI: a closed one has an area (its holes subtracted) and
 * intensity statistics, an open one a length.
 */
const PlanarFreehandROI = createMeasurementMapping({
  reportType: 'Cornerstone:PlanarFreehandROI',
  points: annotation => annotation.data?.contour?.polyline,
  primary: context => {
    const [result] = context.results;
    if (result && !isNumber(result.area) && isNumber(result.length)) {
      return [`${round(result.length)} ${getDisplayUnit(result.unit)}`];
    }
    return [...areaLine(context.results), ...maxLines(context)];
  },
  report: customizedReport('PlanarFreehandROI'),
});

export default PlanarFreehandROI;
