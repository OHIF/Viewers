import { createMeasurementMapping } from './createMeasurementMapping';
import { roiSpec } from './roiSpec';

const CircleROI = createMeasurementMapping(
  roiSpec(
    'Cornerstone:CircleROI',
    unit => [`max (${unit})`, `mean (${unit})`, `std (${unit})`, 'Area', 'Unit'],
    { withPerimeter: true }
  )
);

export default CircleROI;
