import { createMeasurementMapping } from './createMeasurementMapping';

/** An arrow measures nothing: it shows its text. */
const ArrowAnnotate = createMeasurementMapping({
  reportType: 'Cornerstone:ArrowAnnote',
  primary: ({ annotation }) => {
    const text = annotation.data?.text;
    return typeof text === 'string' && text ? [text] : [];
  },
  report: ({ annotation }) => ({ columns: ['Text'], values: [annotation.data?.text] }),
});

export default ArrowAnnotate;
