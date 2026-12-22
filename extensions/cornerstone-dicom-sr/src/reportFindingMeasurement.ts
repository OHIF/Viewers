import { findingLabels } from './findingLabels';
import { metaData } from '@cornerstonejs/core';
import type { StructuredReportFinding } from './structuredReport/types';

type ReportAnnotation = {
  collectionId: string;
  metadata: { displaySetId?: string; referencedImageId?: string; FrameOfReferenceUID?: string };
  data: Partial<StructuredReportFinding> & { label?: string; handles?: { points?: unknown[] } };
};

/** Report graphics without a native measurement adapter still have a panel
 * row. Keep the report's values and reason even before the source arrives. */
export function reportFindingMeasurement(record: unknown, services: AppTypes.Services) {
  const { collectionId, metadata, data } = record as ReportAnnotation;
  const { displaySetService, segmentationService } = services;
  const { referencedImageId, FrameOfReferenceUID, displaySetId } = metadata;
  const instance = referencedImageId ? metaData.get('instance', referencedImageId) : undefined;
  const source = displaySetId && displaySetService.getDisplaySetByUID(displaySetId);
  // A working copy keeps the identity of its report: the catalog may no
  // longer hold that report, or hold another one under its display set id.
  const copy = segmentationService?.getWorkingCopy(collectionId);
  const report = copy ? copy.provenance : displaySetService.getDisplaySetByUID(collectionId);
  const displaySet = source || report;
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
    referenceStudyUID: instance?.StudyInstanceUID ?? displaySet?.StudyInstanceUID,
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
