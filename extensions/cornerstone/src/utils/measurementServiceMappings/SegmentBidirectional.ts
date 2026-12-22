import { createMeasurementMapping } from './createMeasurementMapping';
import { bidirectionalSpec } from './Bidirectional';

const SegmentBidirectional = createMeasurementMapping(
  bidirectionalSpec('Cornerstone:SegmentBidirectional')
);

export default SegmentBidirectional;
