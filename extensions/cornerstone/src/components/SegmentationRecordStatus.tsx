import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icons, useSegmentationExpanded } from '@ohif/ui-next';
import { useSystem } from '@ohif/core';

export function SegmentationRecordStatus() {
  const { commandsManager } = useSystem();
  const { t } = useTranslation('SegmentationPanel');
  const expanded = useSegmentationExpanded();
  const segmentation = expanded?.segmentation;
  const readOnly = !!expanded?.representation?.readOnly;

  if (!segmentation) {
    return null;
  }

  if (readOnly) {
    const kind = segmentation.record?.Modality;
    return (
      <div
        className="text-muted-foreground flex items-center justify-between pl-1.5 text-sm"
        data-cy="segmentation-read-only"
      >
        <span className="flex items-center gap-1">
          <Icons.Lock className="h-4 w-4" />
          {kind ? t('Read-only {{kind}}', { kind }) : t('Read-only')}
        </span>
        {segmentation.canLoad && (
          <Button
            size="sm"
            variant="ghost"
            className="text-primary"
            dataCY="segmentation-load"
            onClick={e => {
              e.stopPropagation();
              commandsManager.run('loadOpened', { segmentationId: segmentation.segmentationId });
            }}
          >
            {t('Common:Load')}
          </Button>
        )}
      </div>
    );
  }

  const { saveState } = segmentation;
  if (!saveState?.dirty && !saveState?.saved) {
    return null;
  }
  return (
    <div
      className={
        saveState.dirty ? 'text-highlight pl-1.5 text-sm' : 'text-muted-foreground pl-1.5 text-sm'
      }
      data-cy="segmentation-save-state"
    >
      {saveState.dirty ? t('Unsaved changes') : t('Saved')}
    </div>
  );
}

export default SegmentationRecordStatus;
