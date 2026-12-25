import { createMeasurementMapping } from './createMeasurementMapping';
import { roiSpec } from './roiSpec';

/** Also the mapping of an SR rectangle. */
const RectangleROI = createMeasurementMapping(
  roiSpec('Cornerstone:RectangleROI', () => [
    'Maximum',
    'Mean',
    'Std Dev',
    'Pixel Unit',
    'Area',
    'Unit',
  ])
);

export default RectangleROI;
