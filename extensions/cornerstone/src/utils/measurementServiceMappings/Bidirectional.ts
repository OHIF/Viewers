import { createMeasurementMapping, isNumber, round } from './createMeasurementMapping';
import getDisplayUnit from './utils/getDisplayUnit';
import type { MeasurementMappingSpec } from './createMeasurementMapping';

/** The long and short axes, shared with the segment bidirectional of a segmentation. */
export const bidirectionalSpec = (reportType: string): MeasurementMappingSpec => ({
  reportType,
  primary: ({ results }) => {
    const [result] = results;
    if (!isNumber(result?.length)) {
      return [];
    }
    const unit = getDisplayUnit(result.unit);
    return [`L: ${round(result.length)} ${unit}`, `W: ${round(result.width)} ${unit}`];
  },
  report: ({ results }) => {
    const [result] = results;
    return result
      ? {
          columns: ['Length', 'Width', 'Unit'],
          values: [result.length, result.width, result.unit],
        }
      : { columns: [], values: [] };
  },
});

const Bidirectional = createMeasurementMapping(bidirectionalSpec('Cornerstone:Bidirectional'));

export default Bidirectional;
