/** A new drawing belongs to the user's default collection. Reports have a
 * lifetime of their own, loaded or not, even on the same images. */
export function isDrawing(measurement): boolean {
  return (
    !!measurement &&
    !measurement.isReadOnly &&
    (!measurement.collectionId || measurement.collectionId === 'default')
  );
}

/** A loaded report, by the collection of its findings: the reader edits it. */
function loadedReport(services: AppTypes.Services, collectionId: string) {
  return services.structuredReportService?.getUnlockedReport(collectionId);
}

/** A viewport that draws to a loaded report tracks only the findings of that
 * report. Opening a report without loading it never starts or clears a tracking
 * session. A loaded report stays tracked when the catalog drops its row. */
export function getReportTarget(servicesManager: AppTypes.ServicesManager, assignment) {
  const id = assignment?.display?.drawTo;
  if (!id || assignment.display.editing === false) {
    return;
  }
  const { displaySetService, viewportGridService } = servicesManager.services;
  const report = loadedReport(servicesManager.services, id);
  if (!report) {
    return;
  }
  const share = viewportGridService.getCollectionShares().find(item => item.collectionId === id);
  const sources = new Set([assignment.source, ...(share?.sourceDisplaySetIds ?? [])]);
  const series = [...sources]
    .map(source => displaySetService.getDisplaySetByUID(source)?.SeriesInstanceUID)
    .filter(Boolean);
  return {
    id,
    study: report.StudyInstanceUID,
    series: [...new Set(series)],
    filter: measurement => measurement.collectionId === id,
  };
}

/** Focus can move to a peer viewport while the report stays loaded. Keep its
 * tracking style and navigation in every viewport that can edit it. */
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
        ([id, access]) => access === 'edit' && loadedReport(services, id)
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

/** Reports listed alongside the viewport's own measurements. Their presence
 * here grants no rights to save or delete them. */
export function getDisplayedReportFilter(services: AppTypes.Services, assignment) {
  const drawTo = assignment?.display?.drawTo;
  const reports = new Set(
    Object.entries(assignment?.display?.collections ?? {})
      .filter(
        ([id, access]) =>
          (access === 'view' &&
            services.displaySetService.getDisplaySetByUID(id)?.isImagingMeasurementReport) ||
          (access !== 'hide' && (!drawTo || drawTo === 'default') && loadedReport(services, id))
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
