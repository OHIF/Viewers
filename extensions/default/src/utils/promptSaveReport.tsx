import { derivedDisplaySets, utils } from '@ohif/core';

import createReportAsync from '../Actions/createReportAsync';
import { createReportDialogPrompt } from '../Panels';
import PROMPT_RESPONSES from './_shared/PROMPT_RESPONSES';

const { filterAnd, filterMeasurementsByStudyUID, filterMeasurementsBySeriesUID } =
  utils.MeasurementFilters;

async function promptSaveReport({ servicesManager, commandsManager, extensionManager }, ctx, evt) {
  const { measurementService, displaySetService } = servicesManager.services;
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

  // The current report and drawings on the same images have separate lifetimes.
  const selected = measurement =>
    (!measurement.collectionId || measurement.collectionId === 'default') &&
    !measurement.isReadOnly &&
    measurementFilter(measurement);
  let savedMeasurementUIDs: string[] = [];
  const copy =
    ctx.workingCopyId &&
    servicesManager.services.segmentationService.getWorkingCopy(ctx.workingCopyId);
  const previous =
    copy &&
    derivedDisplaySets.findInstanceDisplaySet(displaySetService, copy.saved ?? copy.provenance);
  const predecessorImageId =
    previous?.predecessorImageId ??
    (!copy ? findPredecessorImageId(measurementService.getMeasurements(selected)) : undefined);

  try {
    const promptResult = await createReportDialogPrompt({
      title: defaultSaveTitle,
      predecessorImageId,
      defaultSeriesDescription,
      minSeriesNumber: 3000,
      extensionManager,
      servicesManager,
      enableDownload: true,
    });

    if (promptResult.action === PROMPT_RESPONSES.CREATE_REPORT) {
      const { series, seriesNumber, value: reportName, dataSourceName } = promptResult;
      const SeriesDescription = reportName || defaultSeriesDescription;

      // Capture rows after the dialog. Use this exact selection for export and
      // cleanup, including when users edit while the store is in flight.
      const pending = ctx.workingCopyId ? undefined : measurementService.beginSave(selected);
      const getReport = async () => {
        const common = {
          dataSource: dataSourceName,
          options: {
            SeriesDescription,
            SeriesNumber: seriesNumber,
            predecessorImageId: series,
          },
        };
        // A working copy may include hidden or unrenderable findings that do
        // not have a row in the measurements panel. Store the entire collection.
        if (ctx.workingCopyId) {
          const result = await commandsManager.runCommand(
            'saveStructuredReportCopy',
            { ...common, workingCopyId: ctx.workingCopyId },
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

      if (storedDisplaySet && pending?.confirm()) {
        savedMeasurementUIDs = pending.measurements.map(m => m.uid);
        if (storedDisplaySet.predecessorImageId) {
          commandsManager.runCommand('recordMeasurementsPredecessor', {
            measurements: pending.measurements,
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
