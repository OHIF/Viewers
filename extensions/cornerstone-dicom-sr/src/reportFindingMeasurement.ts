import { findingLabels } from './findingLabels';
import { metaData } from '@cornerstonejs/core';
import type { StructuredReportFinding } from './structuredReport/types';

type ReportAnnotation = {
  metadata: {
    displaySetId?: string;
    referencedImageId?: string;
    FrameOfReferenceUID?: string;
    /** The study of the report. */
    sourceStudyInstanceUID?: string;
  };
  data: Partial<StructuredReportFinding> & { label?: string; handles?: { points?: unknown[] } };
};

/** Report graphics without a native measurement adapter still have a panel
 * row. Keep the report's values and reason even before the source arrives. */
export function reportFindingMeasurement(
  record: unknown,
  { displaySetService }: AppTypes.Services
) {
  const { metadata, data } = record as ReportAnnotation;
  const { referencedImageId, FrameOfReferenceUID, displaySetId, sourceStudyInstanceUID } = metadata;
  const instance = referencedImageId ? metaData.get('instance', referencedImageId) : undefined;
  const source = displaySetId && displaySetService.getDisplaySetByUID(displaySetId);
  const primary = findingLabels(data).map(({ label, value }) =>
    value ? [label, value].join(' ') : label
  );
  const secondary = data.reason ? [data.reason] : [];
  return {
    metadata,
    label: data.label,
    referencedImageId,
    FrameOfReferenceUID,
    displaySetInstanceUID: source?.displaySetInstanceUID,
    // An unplaced finding stays in the study of its report.
    referenceStudyUID:
      instance?.StudyInstanceUID ?? source?.StudyInstanceUID ?? sourceStudyInstanceUID,
    referenceSeriesUID: instance?.SeriesInstanceUID ?? source?.SeriesInstanceUID,
    SOPInstanceUID: instance?.SOPInstanceUID,
    frameNumber: data.frameNumber,
    points: data.handles?.points,
    displayText: { primary, secondary },
    TrackingUniqueIdentifier: data.TrackingUniqueIdentifier,
    reportedValues: data.reportedValues,
    status: data.status,
    reason: data.reason,
  };
}
