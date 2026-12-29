import React from 'react';
import { Button, Icons } from '@ohif/ui-next';
import { useSegmentationTableContext, useSegmentationExpanded } from './contexts';
import { useTranslation } from 'react-i18next';

export const AddSegmentRow: React.FC<{ children?: React.ReactNode }> = ({ children = null }) => {
  const { t } = useTranslation('SegmentationPanel');
  const {
    activeRepresentation,
    disableEditing,
    activeSegmentation,
    onSegmentAdd,
    onToggleSegmentationRepresentationVisibility,
    data,
    showAddSegment,
    segmentationRepresentationTypes,
  } = useSegmentationTableContext('AddSegmentRow');

  // Inside an expanded table the row belongs to its own segmentation,
  // including when another row currently has the edit target.
  const expanded = useSegmentationExpanded();
  const segmentation = expanded?.segmentation ?? activeSegmentation;
  const segmentationId = segmentation?.segmentationId;
  const representation = expanded?.representation ?? activeRepresentation;

  // If no segmentations, don't render
  if (!data?.length) {
    return null;
  }

  // This button toggles the parent eye. Individual segment choices are
  // retained when it closes and opens again.
  const visible = representation?.visible !== false;
  const Icon = visible ? <Icons.Hide className="h-6 w-6" /> : <Icons.Show className="h-6 w-6" />;

  const allowAddSegment = showAddSegment && !disableEditing && segmentation?.editable !== false;

  const dataCyTypeSuffix = segmentationRepresentationTypes
    ? `-${segmentationRepresentationTypes[0]}`
    : '';

  return (
    <div className="my-px flex h-7 w-full items-center justify-between rounded pl-0.5 pr-7">
      <div className="mt-1 flex-1">
        {allowAddSegment ? (
          <Button
            size="sm"
            variant="ghost"
            className="pr pl-0.5"
            onClick={() => onSegmentAdd(segmentationId)}
          >
            <Icons.Add />
            {t('Add Segment')}
          </Button>
        ) : null}
      </div>
      <Button
        size="icon"
        variant="ghost"
        aria-pressed={visible}
        aria-label={visible ? t('Hide segmentation') : t('Show segmentation')}
        data-cy={`all-segments-visibility-toggle${dataCyTypeSuffix}`}
        onClick={() =>
          onToggleSegmentationRepresentationVisibility(segmentationId, representation?.type)
        }
      >
        {Icon}
      </Button>
      {children}
    </div>
  );
};
