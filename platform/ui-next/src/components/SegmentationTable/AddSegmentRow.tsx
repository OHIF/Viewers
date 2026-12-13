import React from 'react';
import { Button, Icons } from '@ohif/ui-next';
import { useSegmentationTableContext, useSegmentationExpanded } from './contexts';
import { useTranslation } from 'react-i18next';

export const AddSegmentRow: React.FC<{ children?: React.ReactNode }> = ({ children = null }) => {
  const { t } = useTranslation('SegmentationPanel');
  const {
    activeRepresentation,
    disableEditing,
    activeSegmentationId,
    onSegmentAdd,
    onToggleSegmentationRepresentationVisibility,
    data,
    showAddSegment,
    segmentationRepresentationTypes
  } = useSegmentationTableContext('AddSegmentRow');

  // Prefer the expanded context when this row is rendered inside one and it is
  // active; otherwise fall back to the active segmentation from the table context.
  const expandedContext = useSegmentationExpanded();
  const useExpanded = expandedContext?.isActive === true;
  const segmentationId = useExpanded
    ? expandedContext.segmentation.segmentationId
    : activeSegmentationId;
  const representation = useExpanded ? expandedContext.representation : activeRepresentation;

  // If no segmentations, don't render
  if (!data?.length) {
    return null;
  }

  // Check if all segments are visible
  const allSegmentsVisible =
    representation?.visible !== false &&
    Object.values(representation?.segments || {}).every(segment => segment?.visible !== false);

  const Icon = allSegmentsVisible ? (
    <Icons.Hide className="h-6 w-6" />
  ) : (
    <Icons.Show className="h-6 w-6" />
  );

  const allowAddSegment = showAddSegment && !disableEditing && representation?.canChange !== false;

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
        aria-label={t('Show all segments')}
        aria-pressed={allSegmentsVisible}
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
