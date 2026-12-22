import promptBeginTracking from '../contexts/TrackedMeasurementsContext/promptBeginTracking';
import promptTrackNewSeries from '../contexts/TrackedMeasurementsContext/promptTrackNewSeries';
import promptTrackNewStudy from '../contexts/TrackedMeasurementsContext/promptTrackNewStudy';
import { promptLabelAnnotation, promptSaveReport } from '@ohif/extension-default';

export default {
  'measurement.promptBeginTracking': promptBeginTracking,
  'measurement.promptTrackNewSeries': promptTrackNewSeries,
  'measurement.promptTrackNewStudy': promptTrackNewStudy,
  'measurement.promptLabelAnnotation': promptLabelAnnotation,
  'measurement.promptSaveReport': promptSaveReport,
};
