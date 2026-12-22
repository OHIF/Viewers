import React from 'react';
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  Icons,
  useSegmentationTableContext,
  useSegmentationExpanded,
} from '@ohif/ui-next';
import { useTranslation } from 'react-i18next';
import { useSystem } from '@ohif/core';
import { ExportSegmentationSubMenuItem } from '../components/ExportSegmentationSubMenuItem';

/**
 * The menu of a segmentation in the segmentation panel. What it offers
 * follows what the segmentation is: a read-only record (a stored SEG or
 * RTSTRUCT) is loaded and leaves the pane, never deleted; a working copy is
 * discarded; a segmentation made in this session is deleted.
 */
export const CustomDropdownMenuContent = () => {
  const { commandsManager } = useSystem();
  const { t } = useTranslation('SegmentationPanel');
  const context = useSegmentationTableContext('CustomDropdownMenu');
  const {
    onSegmentationAdd,
    disableEditing,
    onSegmentationRemoveFromViewport,
    onSegmentationEdit,
    onSegmentationDelete,
    exportOptions,
    activeSegmentation,
    activeSegmentationId,
    segmentationRepresentationTypes,
  } = context;
  const { removedSegmentations = [] } = context;
  const expandedContext = useSegmentationExpanded();
  const segmentation = expandedContext?.segmentation ?? activeSegmentation;
  const segmentationId = expandedContext
    ? expandedContext.segmentation.segmentationId
    : activeSegmentationId;

  if (!segmentation || !segmentationId) {
    return null;
  }

  const canEdit = !disableEditing && segmentation.editable;
  const isWorkingCopy = !!segmentation.workingCopy;
  const isRecord = !!segmentation.record;
  const allowExport =
    exportOptions?.find(option => option.segmentationId === segmentationId)?.isExportable ?? false;

  const actions = {
    storeSegmentation: async (id: string, modality = 'SEG') => {
      commandsManager.run({
        commandName: 'saveSegmentation',
        commandOptions: { segmentationId: id, modality },
        context: 'CORNERSTONE',
      });
    },
    downloadCSVSegmentationReport: (id: string) => {
      commandsManager.run('downloadCSVSegmentationReport', { segmentationId: id });
    },
  };

  return (
    <DropdownMenuContent align="start">
      {!disableEditing && (
        <DropdownMenuItem
          onClick={() =>
            onSegmentationAdd({
              segmentationId,
              segmentationRepresentationType: segmentationRepresentationTypes?.[0],
            })
          }
        >
          <Icons.Add className="text-foreground" />
          <span className="pl-2">{t('Create New Segmentation')}</span>
        </DropdownMenuItem>
      )}
      {removedSegmentations.length > 0 && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="pl-1">
            <Icons.Series className="text-foreground" />
            <span className="pl-2">{t('Add to Viewport')}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent>
              {removedSegmentations.map(item => (
                <DropdownMenuItem
                  key={item.segmentationId}
                  onClick={() =>
                    commandsManager.run('addSegmentationToViewport', {
                      segmentationId: item.segmentationId,
                    })
                  }
                >
                  {item.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{t('Manage Current Segmentation')}</DropdownMenuLabel>
      {isRecord && (segmentation.underReview || !(disableEditing || segmentation.viewOnly)) && (
        <DropdownMenuItem
          onClick={() => commandsManager.run('loadFindings', { segmentationId })}
          data-cy="segmentation-menu-load"
        >
          <Icons.LayerSegmentation className="text-foreground" />
          <span className="pl-2">{t('Common:Load')}</span>
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={() => onSegmentationRemoveFromViewport(segmentationId)}>
        <Icons.Series className="text-foreground" />
        <span className="pl-2">{t('Remove from Viewport')}</span>
      </DropdownMenuItem>
      {canEdit && (
        <DropdownMenuItem onClick={() => onSegmentationEdit(segmentationId)}>
          <Icons.Rename className="text-foreground" />
          <span className="pl-2">{t('Rename')}</span>
        </DropdownMenuItem>
      )}
      <ExportSegmentationSubMenuItem
        segmentationId={segmentationId}
        segmentationRepresentationType={segmentationRepresentationTypes?.[0]}
        allowExport={allowExport}
        actions={actions}
      />
      {!isRecord && canEdit && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => onSegmentationDelete(segmentationId)}>
            <Icons.Delete className="text-red-600" />
            <span className="pl-2 text-red-600">
              {isWorkingCopy ? t('Discard Copy') : t('Delete')}
            </span>
          </DropdownMenuItem>
        </>
      )}
    </DropdownMenuContent>
  );
};
