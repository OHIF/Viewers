import { utils } from '@ohif/core';
import i18n from '@ohif/i18n';

import createReportAsync from '../Actions/createReportAsync';
import { createReportDialogPrompt } from '../Panels';
import PROMPT_RESPONSES from './_shared/PROMPT_RESPONSES';
import { getLoadedReportIds, promptReportChoice } from './promptReportChoice';
import type { ReportChoice } from './promptReportChoice';

const { filterAnd, filterMeasurementsByStudyUID, filterMeasurementsBySeriesUID } =
  utils.MeasurementFilters;

async function promptSaveReport({ servicesManager, commandsManager, extensionManager }, ctx, evt) {
  const { measurementService, displaySetService, structuredReportService } =
    servicesManager.services;
  const viewportId = evt.viewportId ?? evt.data?.viewportId;
  const isBackupSave = evt.isBackupSave ?? evt.data?.isBackupSave;
  const StudyInstanceUID = evt?.data?.StudyInstanceUID || ctx.trackedStudy;
  const SeriesInstanceUID = evt?.data?.SeriesInstanceUID;
  const { displaySetInstanceUID } = evt.data ?? evt;

  const {
    trackedSeries,
    measurementFilter = filterAnd(
      filterMeasurementsByStudyUID(StudyInstanceUID),
      filterMeasurementsBySeriesUID(trackedSeries)
    ),
    defaultSaveTitle = 'Save Measurements',
    defaultSeriesDescription = 'Measurements',
  } = ctx;
  let displaySetInstanceUIDs;

  // The reader's drawings, and the findings of a loaded report. A report that
  // is not loaded is stored already.
  const isLoadedFinding = measurement =>
    !!structuredReportService?.getUnlockedReport(measurement.collectionId);
  const selected = measurement =>
    !measurement.isReadOnly &&
    (!measurement.collectionId ||
      measurement.collectionId === 'default' ||
      isLoadedFinding(measurement)) &&
    measurementFilter(measurement);
  let savedMeasurementUIDs: string[] = [];
  const measurements = measurementService.getMeasurements(selected);
  const reportIds = getLoadedReportIds(measurements, servicesManager.services);
  // One save writes one report. A single loaded report takes the drawings of the
  // selection with it. Of several, the reader picks the one to save.
  const hasChoice = reportIds.length > 1;

  try {
    const choice: ReportChoice | undefined = hasChoice
      ? await promptReportChoice(servicesManager.services, {
          title: i18n.t('MeasurementTable:What do you want to save?'),
          choices: splitByReport(measurements, reportIds, structuredReportService),
        })
      : { reportId: reportIds[0], measurements };
    const reportId = choice?.reportId;
    const promptResult =
      choice &&
      (await createReportDialogPrompt({
        title: defaultSaveTitle,
        // A loaded report is saved as a new version of it.
        predecessorImageId: reportId
          ? structuredReportService.getPredecessorImageId(reportId)
          : findPredecessorImageId(choice.measurements),
        defaultSeriesDescription,
        minSeriesNumber: 3000,
        extensionManager,
        servicesManager,
        enableDownload: true,
      }));

    if (promptResult?.action === PROMPT_RESPONSES.CREATE_REPORT) {
      const { series, seriesNumber, value: reportName, dataSourceName } = promptResult;
      const SeriesDescription = reportName || defaultSeriesDescription;

      // Capture rows after the dialog. Use this exact selection for export and
      // cleanup, including when users edit while the store is in flight. It never
      // has the findings of another report, such as one that loaded meanwhile.
      const drawings = hasChoice && new Set(choice.measurements.map(m => m.uid));
      const pending = measurementService.beginSave(
        measurement =>
          selected(measurement) &&
          (isLoadedFinding(measurement)
            ? measurement.collectionId === reportId
            : !drawings || drawings.has(measurement.uid))
      );
      const getReport = async () => {
        const common = {
          dataSource: dataSourceName,
          options: {
            SeriesDescription,
            SeriesNumber: seriesNumber,
            predecessorImageId: series,
          },
        };
        if (reportId) {
          // The command stores the whole report, with the drawings of the selection.
          const result = await commandsManager.runCommand(
            'saveStructuredReport',
            {
              ...common,
              displaySetInstanceUID: reportId,
              measurementData: pending.measurements.filter(m => m.collectionId !== reportId),
            },
            'CORNERSTONE_STRUCTURED_REPORT'
          );
          return result?.receipt;
        }
        return commandsManager.runCommand(
          'storeMeasurements',
          { ...common, measurementData: pending.measurements },
          'CORNERSTONE_STRUCTURED_REPORT'
        );
      };

      displaySetInstanceUIDs = await createReportAsync({
        servicesManager,
        getReport,
      });

      // The report just written is what these measurements are now stored as, so
      // saving them again offers to extend that series rather than making
      // another one.  Measurements are not reloaded from the report they were
      // stored into, so this is recorded on them directly.
      const storedDisplaySet = displaySetInstanceUIDs?.length
        ? displaySetService.getDisplaySetByUID(displaySetInstanceUIDs[0])
        : undefined;

      if (storedDisplaySet && pending.confirm()) {
        savedMeasurementUIDs = pending.measurements.map(m => m.uid);
        // A finding of a loaded report keeps naming the report that it came from.
        const savedDrawings = pending.measurements.filter(m => !isLoadedFinding(m));
        if (savedDrawings.length && storedDisplaySet.predecessorImageId) {
          commandsManager.runCommand('recordMeasurementsPredecessor', {
            measurements: savedDrawings,
            predecessorImageId: storedDisplaySet.predecessorImageId,
          });
        }
      }
    }

    return {
      // A download or a clipboard export leaves the tracked work editable.
      userResponse: displaySetInstanceUIDs?.length ? promptResult.action : PROMPT_RESPONSES.CANCEL,
      createdDisplaySetInstanceUIDs: displaySetInstanceUIDs,
      savedMeasurementUIDs,
      StudyInstanceUID,
      SeriesInstanceUID,
      viewportId,
      isBackupSave,
      displaySetInstanceUID,
    };
  } catch (error) {
    console.warn('Unable to save report', error);
    return null;
  }
}

/**
 * What the reader can save when several reports are loaded: each report, and the
 * drawings that are in none of them. A drawing that was saved with a report stays
 * in it: both name the version that was stored last.
 */
function splitByReport(measurements, reportIds: string[], structuredReportService): ReportChoice[] {
  const drawings = measurements.filter(m => !reportIds.includes(m.collectionId));
  const reportOf = ({ predecessorImageId }) =>
    reportIds.find(
      id =>
        predecessorImageId &&
        predecessorImageId === structuredReportService.getPredecessorImageId(id)
    );
  return [...reportIds, undefined]
    .map(reportId => ({
      reportId,
      measurements: drawings.filter(drawing => reportOf(drawing) === reportId),
    }))
    .filter(choice => choice.reportId || choice.measurements.length);
}

export function findPredecessorImageId(annotations) {
  let predecessorImageId;
  for (const annotation of annotations) {
    if (
      predecessorImageId &&
      annotation.predecessorImageId &&
      annotation.predecessorImageId !== predecessorImageId
    ) {
      console.warn('Found multiple source predecessors, not defaulting to same series');
      return;
    }
    predecessorImageId ||= annotation.predecessorImageId;
  }
  return predecessorImageId;
}

export default promptSaveReport;
