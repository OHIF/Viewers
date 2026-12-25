import { createMeasurementMapping, isNumber, round } from './createMeasurementMapping';
import getDisplayUnit from './utils/getDisplayUnit';

/** The value under the point, for each measured target (a fusion has two). */
const Probe = createMeasurementMapping({
  reportType: 'Cornerstone:Probe',
  primary: ({ results, displaySet }) => {
    // A SCOORD3D point can appear on many series. The most recently
    // rendered image's pixel value is not a property of that finding.
    if (!displaySet) {
      return [];
    }
    const [result] = results;
    return isNumber(result?.value)
      ? [`${round(result.value)} ${getDisplayUnit(result.modalityUnit)}`.trim()]
      : [];
  },
  report: ({ results, displaySet }) =>
    displaySet && {
      columns: results.map(result => `Probe (${getDisplayUnit(result.modalityUnit)})`),
      values: results.map(result => result.value),
    },
});

export default Probe;
