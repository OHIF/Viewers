import { createMeasurementMapping } from './createMeasurementMapping';
import { roiSpec } from './roiSpec';

const EllipticalROI = createMeasurementMapping(
  roiSpec('Cornerstone:EllipticalROI', unit => [
    `max (${unit})`,
    `mean (${unit})`,
    `std (${unit})`,
    'Area',
    'Unit',
  ])
);

export default EllipticalROI;
