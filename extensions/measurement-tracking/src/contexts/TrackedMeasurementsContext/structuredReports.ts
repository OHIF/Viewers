/** A new drawing belongs to the user's default collection. Imported reports
 * and their working copies have separate lifetimes, even on the same images. */
export function isDrawing(measurement): boolean {
  return (
    !!measurement &&
    !measurement.isReadOnly &&
    (!measurement.collectionId || measurement.collectionId === 'default')
  );
}

/** A pane explicitly editing a report tracks only the findings of that copy.
 * Merely reviewing a report never starts or clears a tracking session. The
 * copy keeps the study, series and SOP instance of its report: it stays
 * tracked when the catalog drops that report, and takes nothing from another
 * report under its display set id. */
export function getReportTarget(servicesManager: AppTypes.ServicesManager, assignment) {
  const drawTo = assignment?.display?.drawTo;
  if (!drawTo || assignment.display.editing === false) {
    return;
  }
  const { segmentationService, displaySetService, viewportGridService } = servicesManager.services;
  const copy = segmentationService?.getWorkingCopy(drawTo);
  const report = copy?.kind === 'annotation' ? copy.provenance : undefined;
  if (!report?.StudyInstanceUID || !report.SeriesInstanceUID || !report.SOPInstanceUID) {
    return;
  }
  const share = viewportGridService
    .getCollectionShares()
    .find(item => item.collectionId === copy.collectionId);
  const sources = new Set([assignment.source, ...(share?.sourceDisplaySetIds ?? [])]);
  const series = [...sources]
    .map(id => displaySetService.getDisplaySetByUID(id)?.SeriesInstanceUID)
    .filter(Boolean);
  return {
    copy,
    study: report.StudyInstanceUID,
    series: [...new Set(series)],
    filter: measurement => measurement.collectionId === copy.collectionId,
  };
}

export function trackedEditableFilter({
  trackedStudy,
  trackedSeries,
}: {
  trackedStudy?: string;
  trackedSeries?: string[];
}) {
  return measurement =>
    isDrawing(measurement) &&
    (!trackedStudy || measurement.referenceStudyUID === trackedStudy) &&
    (trackedSeries ?? []).includes(measurement.referenceSeriesUID);
}
