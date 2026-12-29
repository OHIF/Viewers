import { createMeasurementMapping, round } from './createMeasurementMapping';

type DirectionalValues = {
  xValues?: number[];
  yValues?: number[];
  units?: string[];
  isUnitless?: boolean;
};

/** The time and the distance between two points of an ultrasound region. */
const UltrasoundDirectional = createMeasurementMapping({
  reportType: 'Cornerstone:UltrasoundDirectional',
  primary: ({ results }) => {
    const { xValues, yValues, units = [], isUnitless } = (results[0] ?? {}) as DirectionalValues;
    if (!xValues || !yValues) {
      return [];
    }
    if (isUnitless) {
      return [`${round(xValues[0])} ${units[0]}`];
    }
    return [
      `${round(Math.abs(xValues[1] - xValues[0]))} ${units[0]}`,
      `${round(Math.abs(yValues[1] - yValues[0]))} ${units[1]}`,
    ];
  },
  report: ({ results }) => {
    const { xValues, yValues, units = [], isUnitless } = (results[0] ?? {}) as DirectionalValues;
    if (!xValues || !yValues) {
      return { columns: [], values: [] };
    }
    return isUnitless
      ? { columns: ['Length' + units[0]], values: [round(xValues[0])] }
      : {
          columns: ['Time' + units[0], 'Length' + units[1]],
          values: [
            round(Math.abs(xValues[1] - xValues[0])),
            round(Math.abs(yValues[1] - yValues[0])),
          ],
        };
  },
});

export default UltrasoundDirectional;
