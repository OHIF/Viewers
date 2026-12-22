import { createMeasurementMapping, isNumber, round } from './createMeasurementMapping';
import type { MeasurementMappingSpec } from './createMeasurementMapping';

const DEGREES = '\u00B0';

/** One angle in degrees, shared with the Cobb angle. */
export const angleSpec = (reportType: string): MeasurementMappingSpec => ({
  reportType,
  primary: ({ results }) => {
    const [result] = results;
    return isNumber(result?.angle) ? [`${round(result.angle)} ${DEGREES}`] : [];
  },
  report: ({ results }) => {
    const [result] = results;
    return result
      ? { columns: [`Angle (${DEGREES})`], values: [result.angle] }
      : { columns: [], values: [] };
  },
});

const Angle = createMeasurementMapping(angleSpec('Cornerstone:Angle'));

export default Angle;
