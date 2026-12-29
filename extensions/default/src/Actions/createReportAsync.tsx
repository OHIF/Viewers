import type { ReportResult } from './createReportStore';
import { dataSourceSignal } from '../dataSourceSession';

type CreateReportOptions = {
  servicesManager: AppTypes.ServicesManager;
  getReport: () => Promise<ReportResult | undefined>;
  reportType?: string;
  successMessage?: string;
  /**
   * Names what is saved, and its format. The errors of its earlier attempts
   * leave the screen when the next one fails or is stored.
   */
  saveKey?: string;
};

/**
 * The ids of the errors on display for each `saveKey`: one, or more after attempts that overlapped.
 * They end with the data source session.
 */
const shownErrors = new WeakMap<AbortSignal, Map<string, Set<string>>>();

/** Return a catalog ID only when the exact stored instance can be opened. */
export default async function createReportAsync({
  servicesManager,
  getReport,
  reportType = 'Measurements',
  successMessage,
  saveKey,
}: CreateReportOptions): Promise<string[] | undefined> {
  const { displaySetService, uiNotificationService, uiDialogService } = servicesManager.services;
  const signal = dataSourceSignal();
  const title = 'Create Report';
  const errors = shownErrors.get(signal) ?? new Map<string, Set<string>>();
  shownErrors.set(signal, errors);
  // Attempts can end in another order than they began. Each takes away the errors that were there
  // at its start, and none that came after it.
  const earlierErrors = [...(errors.get(saveKey) ?? [])];
  const hideEarlierErrors = () => {
    const current = errors.get(saveKey);
    earlierErrors.filter(id => current?.delete(id)).forEach(id => uiNotificationService.hide(id));
    if (!current?.size) {
      errors.delete(saveKey);
    }
  };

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

    hideEarlierErrors();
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
    hideEarlierErrors();
    // A notification of its own: one that takes the id of the earlier error could leave too soon.
    const errorId = uiNotificationService.show({
      title,
      message: error.message || `Failed to store ${reportType}`,
      type: 'error',
      duration: 8000,
      // By default the same error stays hidden for a while. The user saved again and needs an answer.
      allowDuplicates: true,
    });
    // The end-to-end build shows nothing, and gives no id. `hide` without one closes everything.
    if (saveKey && errorId !== undefined && errorId !== null) {
      errors.set(saveKey, (errors.get(saveKey) ?? new Set<string>()).add(errorId));
    }
    throw error;
  } finally {
    if (!signal.aborted) {
      uiDialogService.hide('loading-dialog');
    }
  }
}
