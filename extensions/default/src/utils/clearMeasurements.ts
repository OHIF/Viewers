import i18n from '@ohif/i18n';

import { getLoadedReportIds, promptReportChoice } from './promptReportChoice';
import type { ReportChoice } from './promptReportChoice';

/**
 * Deletes the measurements of a selection, as one edit that undo restores.
 * A loaded report that is selected whole goes through its own command instead,
 * which asks first when it has unsaved changes. When the selection has more
 * than one of these, the reader picks the one to delete, and the rest stay.
 */
export default async function clearMeasurements(
  { servicesManager, commandsManager }: Pick<withAppTypes, 'servicesManager' | 'commandsManager'>,
  measurementFilter?: Parameters<AppTypes.MeasurementService['getMeasurements']>[0]
): Promise<void> {
  const { services } = servicesManager;
  const { measurementService } = services;
  // Read the sources once. A report can span studies, so a panel filtered
  // to this study may include only part of it.
  const measurements = measurementService.getMeasurements();
  const selection: typeof measurements = [];
  const partial = new Set<string>();
  for (const measurement of measurements) {
    if (!measurementFilter || measurementFilter.call(measurementService, measurement)) {
      selection.push(measurement);
    } else if (measurement.collectionId) {
      partial.add(measurement.collectionId);
    }
  }
  const reportIds = getLoadedReportIds(selection, services).filter(id => !partial.has(id));
  const others = selection.filter(
    m => !reportIds.includes(m.collectionId) && !m.isReadOnly && !m.isLocked
  );
  const choices: ReportChoice[] = reportIds.map(reportId => ({ reportId, measurements: [] }));
  if (others.length) {
    choices.push({ measurements: others });
  }

  const choice =
    choices.length > 1
      ? await promptReportChoice(services, {
          title: i18n.t('MeasurementTable:What do you want to delete?'),
          choices,
        })
      : choices[0];
  if (choice?.reportId) {
    await commandsManager.runCommand(
      'deleteStructuredReport',
      { displaySetInstanceUID: choice.reportId },
      'CORNERSTONE_STRUCTURED_REPORT'
    );
  } else if (choice) {
    // Measurements can arrive during the dialog. Only delete rows the reader
    // saw, even when a different source uses the same measurement UID.
    const key = (m: (typeof others)[number]) => `${m.source.uid}:${m.uid}`;
    const selected = new Set(others.map(key));
    measurementService.clearMeasurements(m => selected.has(key(m)));
  }
}
