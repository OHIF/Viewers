import { createMeasurementMapping } from './createMeasurementMapping';

/** A pleura line or a B-line: it measures nothing and shows its kind. */
const UltrasoundPleuraBLine = createMeasurementMapping({
  reportType: 'Cornerstone:UltrasoundPleuraBLine',
  primary: ({ annotation }) =>
    annotation.data?.annotationType ? [`Annotation : ${annotation.data.annotationType}`] : [],
  report: ({ annotation }) => ({
    columns: ['AnnotationType'],
    values: [annotation.data?.annotationType],
  }),
});

export default UltrasoundPleuraBLine;
