import i18n from '@ohif/i18n';

import { createMeasurementMapping } from './createMeasurementMapping';
import { bidirectionalSpec } from './Bidirectional';
import { isBidirectionalOutdated } from '../outdatedBidirectionals';

const SegmentBidirectional = createMeasurementMapping({
  ...bidirectionalSpec('Cornerstone:SegmentBidirectional'),
  outdatedMessage: annotationUID =>
    isBidirectionalOutdated(annotationUID)
      ? [i18n.t('MeasurementTable:Segment changed'), i18n.t('MeasurementTable:Select to review')]
      : undefined,
});

export default SegmentBidirectional;
