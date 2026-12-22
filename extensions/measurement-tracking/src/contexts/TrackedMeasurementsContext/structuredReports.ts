/** A new drawing belongs to the user's default collection. Imported reports
 * and their working copies have separate lifetimes, even on the same images. */
export function isDrawing(measurement): boolean {
  return (
    !!measurement &&
    !measurement.isReadOnly &&
    (!measurement.collectionId || measurement.collectionId === 'default')
  );
}

function reportCopy(services: AppTypes.Services, id: string) {
  if (id === 'default') {
    return;
  }
  const copy = services.segmentationService?.getWorkingCopy(id);
  const report = copy?.kind === 'annotation' ? copy.provenance : undefined;
  if (report?.StudyInstanceUID && report.SeriesInstanceUID && report.SOPInstanceUID) {
    return copy;
  }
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
  const { displaySetService, viewportGridService } = servicesManager.services;
  const copy = reportCopy(servicesManager.services, drawTo);
  if (!copy) {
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
    study: copy.provenance.StudyInstanceUID,
    series: [...new Set(series)],
    filter: measurement => measurement.collectionId === copy.collectionId,
  };
}

/** Focus can move to a peer pane while the report stays loaded. Keep its
 * tracking style and navigation in every pane that shows the editable copy. */
export function withLoadedReportSeries(
  services: AppTypes.Services,
  viewports: ReadonlyMap<string, Pick<AppTypes.ViewportGrid.Viewport, 'assignment'>>,
  trackedSeries: string[] = []
) {
  const series = new Set<string>();
  for (const { assignment } of viewports.values()) {
    const display = assignment?.display;
    if (!display?.collections || display.editing === false) {
      continue;
    }
    if (
      Object.entries(display.collections).some(
        ([id, access]) => access === 'edit' && reportCopy(services, id)
      )
    ) {
      const uid = services.displaySetService.getDisplaySetByUID(
        assignment.source
      )?.SeriesInstanceUID;
      if (uid) {
        series.add(uid);
      }
    }
  }
  if (!series.size) {
    return trackedSeries;
  }
  trackedSeries.forEach(uid => series.add(uid));
  return [...series];
}

/** Reports listed alongside the pane's own measurements. Their presence
 * here grants no rights to save or discard them. */
export function getDisplayedReportFilter(services: AppTypes.Services, assignment) {
  const drawTo = assignment?.display?.drawTo;
  const reports = new Set(
    Object.entries(assignment?.display?.collections ?? {})
      .filter(
        ([id, access]) =>
          (access === 'view' &&
            services.displaySetService.getDisplaySetByUID(id)?.isImagingMeasurementReport) ||
          (access !== 'hide' && (!drawTo || drawTo === 'default') && reportCopy(services, id))
      )
      .map(([id]) => id)
  );
  return measurement => reports.has(measurement.collectionId);
}

export type DrawingSelection = {
  trackedStudy?: string;
  trackedSeries?: string[];
};

export function trackedEditableFilter({ trackedStudy, trackedSeries }: DrawingSelection) {
  return measurement =>
    isDrawing(measurement) &&
    (!trackedStudy || measurement.referenceStudyUID === trackedStudy) &&
    (trackedSeries ?? []).includes(measurement.referenceSeriesUID);
}

// Calibration and the ultrasound panel's JSON annotations have no report to save.
const NOT_FOR_REPORTS = new Set(['CalibrationLine', 'UltrasoundPleuraBLineTool']);

/** Exit and study changes protect the same set of unsaved drawings. */
export function hasUnsavedDrawings(
  measurementService: AppTypes.Services['measurementService'],
  selection: DrawingSelection
): boolean {
  if (!selection.trackedSeries?.length) {
    return false;
  }
  const isTracked = trackedEditableFilter(selection);
  return (
    measurementService.getMeasurements(
      measurement =>
        measurement.isDirty && isTracked(measurement) && !NOT_FOR_REPORTS.has(measurement.toolName)
    ).length > 0
  );
}
