import { createMeasurementMapping } from './createMeasurementMapping';
import { areaLine } from './roiSpec';

const LivewireContour = createMeasurementMapping({
  reportType: 'Cornerstone:Livewire',
  points: annotation => annotation.data?.contour?.polyline,
  primary: ({ results }) => areaLine(results),
});

export default LivewireContour;
