import { createMeasurementMapping, isNumber, round } from './createMeasurementMapping';
import getDisplayUnit from './utils/getDisplayUnit';

/** Length, and the calibration line that draws like it. */
const Length = createMeasurementMapping({
  reportType: 'Cornerstone:Length',
  primary: ({ results }) => {
    const [result] = results;
    return isNumber(result?.length)
      ? [`${round(result.length)} ${getDisplayUnit(result.unit)}`]
      : [];
  },
  report: ({ results }) => {
    const [result] = results;
    return result
      ? { columns: ['Length', 'Unit'], values: [result.length, result.unit] }
      : { columns: [], values: [] };
  },
});

export default Length;
