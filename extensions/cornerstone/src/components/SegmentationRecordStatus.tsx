import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Icons, useSegmentationExpanded } from '@ohif/ui-next';
import { useCustomization, useSystem } from '@ohif/core';

/**
 * What a listed segmentation is, under its header: a read-only record (a
 * stored SEG or RTSTRUCT), with Load while loading it changes something, or
 * the editable segmentation that was loaded from one, with whether it has
 * changes that are not saved. Nothing for a segmentation made in this session.
 */
export function SegmentationRecordStatus() {
  const { commandsManager } = useSystem();
  const { t } = useTranslation('SegmentationPanel');
  const disableEditing = useCustomization<boolean>('panelSegmentation.disableEditing');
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
        {(segmentation.underReview || !(disableEditing || segmentation.viewOnly)) && (
          <Button
            size="sm"
            variant="ghost"
            className="text-primary"
            dataCY="segmentation-load"
            onClick={e => {
              e.stopPropagation();
              commandsManager.run('loadFindings', { segmentationId: segmentation.segmentationId });
            }}
          >
            {t('Common:Load')}
          </Button>
        )}
      </div>
    );
  }

  const { workingCopy } = segmentation;
  if (!workingCopy) {
    return null;
  }
  const state = workingCopy.dirty
    ? t('Unsaved changes')
    : workingCopy.saved
      ? t('Saved')
      : t('No changes');
  return (
    <div
      className="text-muted-foreground flex items-center justify-between gap-2 py-1 pl-1.5 pr-2 text-sm"
      data-cy="segmentation-working-copy"
    >
      <span
        className="truncate"
        title={segmentation.copyOf}
      >
        {t('Common:Loaded from {{label}}', { label: segmentation.copyOf })}
      </span>
      <span
        className={workingCopy.dirty ? 'text-highlight shrink-0' : 'shrink-0'}
        data-cy="segmentation-working-copy-state"
      >
        {state}
      </span>
    </div>
  );
}

export default SegmentationRecordStatus;
