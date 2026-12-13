import { utilities } from '@cornerstonejs/core';
import { annotation, display } from '@cornerstonejs/tools';
import { Enums } from '@ohif/extension-cornerstone';

type Service = AppTypes.Services['measurementService'];
type Reading = { StudyInstanceUID: string; SeriesInstanceUIDs: string[] };

/** Ending a reading includes the user's locked measurements. An ordinary
 * delete never unlocks anything. Sign-off and locks above the measurement
 * continue to apply. Keep unlock, removal and tracking in a single step. */
export default function endReading(
  service: Service,
  trackingContext?: Reading,
  filter?: Parameters<Service['getMeasurements']>[0]
) {
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  const locks = [];
  for (const { uid: annotationUID, source } of service.getMeasurements(filter)) {
    if (source?.name !== Enums.CORNERSTONE_3D_TOOLS_SOURCE_NAME) continue;
    const record = annotation.state.getAnnotation(annotationUID);
    if (
      !record?.isLocked ||
      record.parentAnnotationUID ||
      record.childAnnotationUIDs?.length ||
      record.data?.segmentation
    )
      continue;
    if (
      display.check('lock', { annotationUID }).allowed &&
      display.check('edit', { collectionId: record.collectionId }).allowed
    )
      locks.push({ annotationUID });
  }
  history.startGroupRecording();
  try {
    if (locks.length) display.setLocked(locks, false);
    service.clearMeasurements(filter, { trackingContext });
  } finally {
    history.endGroupRecording();
  }
}
