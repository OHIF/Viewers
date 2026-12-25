import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ohif/ui-next';

/** One thing to save or delete: a loaded report, or measurements on their own. */
export type ReportChoice = {
  /** The collection of the report. */
  reportId?: string;
  /** The measurements on their own, or the drawings that go with the report. */
  measurements: { uid: string; isDirty?: boolean }[];
};

type ReportChoiceDialogProps = {
  options: { label?: string; isUnsaved: boolean }[];
  onChoose: (index: number) => void;
  hide: () => void;
};

function ReportChoiceDialog({ options, onChoose, hide }: ReportChoiceDialogProps) {
  const { t } = useTranslation('MeasurementTable');
  return (
    <div className="flex flex-col gap-2">
      {options.map(({ label, isUnsaved }, index) => (
        <Button
          key={index}
          variant="outline"
          className="h-auto justify-between gap-3 whitespace-normal text-left"
          dataCY="report-choice"
          onClick={() => {
            onChoose(index);
            hide();
          }}
        >
          <span>{label ?? t('Other measurements')}</span>
          {isUnsaved && (
            <span className="text-highlight shrink-0 text-sm">{t('Unsaved changes')}</span>
          )}
        </Button>
      ))}
    </div>
  );
}

/** The collections of the loaded reports that have some of these measurements. */
export function getLoadedReportIds(
  measurements: { collectionId?: string }[],
  services: AppTypes.Services
): string[] {
  const { structuredReportService } = services;
  const collectionIds = new Set(measurements.map(({ collectionId }) => collectionId));
  return [...collectionIds].filter(id => structuredReportService?.getUnlockedReport(id));
}

/**
 * Asks which loaded report, or which other measurements, an action is for.
 * Resolves to undefined when the reader closes the dialog.
 */
export function promptReportChoice(
  services: AppTypes.Services,
  { title, choices }: { title: string; choices: ReportChoice[] }
): Promise<ReportChoice | undefined> {
  const { uiDialogService, structuredReportService } = services;
  const options = choices.map(({ reportId, measurements }) => {
    const report = reportId && structuredReportService.getUnlockedReport(reportId);
    return {
      // Reports can share a description, and versions of one also a series.
      label: report
        ? `${report.label} (S: ${report.SeriesNumber ?? '-'} I: ${report.instance?.InstanceNumber ?? '-'})`
        : undefined,
      isUnsaved:
        measurements.some(({ isDirty }) => isDirty) ||
        (!!report && structuredReportService.hasUnsavedChanges(reportId)),
    };
  });
  return new Promise(resolve => {
    uiDialogService.show({
      id: 'report-choice',
      title,
      content: ReportChoiceDialog,
      contentProps: { options, onChoose: (index: number) => resolve(choices[index]) },
      shouldCloseOnEsc: true,
      onClose: id => {
        uiDialogService.hide(id);
        resolve(undefined);
      },
    });
  });
}
