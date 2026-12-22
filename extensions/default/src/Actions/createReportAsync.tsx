import type { ReportResult } from './createReportStore';
import { dataSourceSignal } from '../dataSourceSession';

type CreateReportOptions = {
  servicesManager: AppTypes.ServicesManager;
  getReport: () => Promise<ReportResult | undefined>;
  reportType?: string;
  successMessage?: string;
};

/** Return a catalog ID only when the exact stored instance can be opened. */
export default async function createReportAsync({
  servicesManager,
  getReport,
  reportType = 'Measurements',
  successMessage,
}: CreateReportOptions): Promise<string[] | undefined> {
  const { displaySetService, uiNotificationService, uiDialogService } = servicesManager.services;
  const signal = dataSourceSignal();
  const title = 'Create Report';

  try {
    const result = await getReport();
    if (!result || signal.aborted) {
      return;
    }
    if (result.kind !== 'stored') {
      uiNotificationService.show({
        title,
        message: result.kind === 'download' ? 'Download started' : 'Copied to clipboard',
        type: 'info',
      });
      return;
    }

    const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = result.instance;
    const displaySet = displaySetService.getDisplaySetForSOPInstanceUID(
      SOPInstanceUID,
      SeriesInstanceUID
    );
    if (!displaySet || displaySet.StudyInstanceUID !== StudyInstanceUID) {
      throw new Error('The report was stored, but its instance is unavailable in this viewer.');
    }

    uiNotificationService.show({
      title,
      message: successMessage ?? `${reportType} saved successfully`,
      type: 'success',
    });
    return [displaySet.displaySetInstanceUID];
  } catch (error) {
    if (signal.aborted) {
      return;
    }
    uiNotificationService.show({
      title,
      message: error.message || `Failed to store ${reportType}`,
      type: 'error',
    });
    throw error;
  } finally {
    if (!signal.aborted) {
      uiDialogService.hide('loading-dialog');
    }
  }
}
