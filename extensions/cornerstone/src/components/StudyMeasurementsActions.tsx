import React from 'react';
import { Button, Icons } from '@ohif/ui-next';
import { useSystem } from '@ohif/core';
import { useTranslation } from 'react-i18next';

// Columns come from the service, but only the measurements listed in this
// group belong to its actions. Another source can reuse a measurement UID.
function filterForRows(items) {
  const key = ({ source, uid }) => JSON.stringify([source?.uid, uid]);
  const selected = new Set(items.map(key));
  return item => selected.has(key(item));
}

export function StudyMeasurementsActions({ items, StudyInstanceUID, measurementFilter, actions }) {
  const { commandsManager } = useSystem();
  const { t } = useTranslation('MeasurementTable');
  const disabled = !items?.length;
  const readOnly = items?.every(
    item => item.isReadOnly || (actions?.editableFilter && !actions.editableFilter(item))
  );

  if (disabled) {
    return null;
  }

  return (
    <div className="bg-background flex h-9 w-full items-center rounded pr-0.5">
      <div className="flex space-x-1">
        <Button
          size="sm"
          variant="ghost"
          className="pl-1.5"
          onClick={e => {
            e.stopPropagation();
            // Include hidden rows in the selected group.
            commandsManager.runCommand('downloadCSVMeasurementsReport', {
              StudyInstanceUID,
              measurementFilter: filterForRows(items),
            });
          }}
        >
          <Icons.Download className="h-5 w-5" />
          <span className="pl-1">CSV</span>
        </Button>

        {!readOnly && (
          <>
            <Button
              size="sm"
              variant="ghost"
              className="pl-0.5"
              data-cy="save-measurements"
              onClick={e => {
                e.stopPropagation();
                if (actions?.createSR) {
                  actions.createSR({ StudyInstanceUID, measurementFilter });
                  return;
                }
                commandsManager.run('promptSaveReport', {
                  StudyInstanceUID,
                  measurementFilter: measurementFilter ?? filterForRows(items),
                });
              }}
            >
              <Icons.Add />
              {t('Save')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="pl-0.5"
              onClick={e => {
                e.stopPropagation();
                if (actions?.onDelete) {
                  actions.onDelete();
                  return;
                }
                commandsManager.runCommand('clearMeasurements', {
                  measurementFilter: measurementFilter ?? filterForRows(items),
                });
              }}
            >
              <Icons.Delete />
              {t('Delete')}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export default StudyMeasurementsActions;
