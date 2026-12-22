import { annotation as cstAnnotation, segmentation as cstSegmentation } from '@cornerstonejs/tools';
import React, { useEffect, useState } from 'react';
import { Separator, Button, Tooltip, TooltipTrigger, TooltipContent, Icons } from '@ohif/ui-next';
import { useTranslation } from 'react-i18next';
import { useSystem, utils } from '@ohif/core';

import type { SegmentCachedStats } from '../utils/updateSegmentationStats';

const { roundNumber } = utils;

interface CustomSegmentStatisticsHeaderProps {
  segmentationId: string;
  segmentIndex: number;
}

type Services = AppTypes.Services;

/** The eye of the bidirectional measurement in the active pane, or its shared eye. */
function bidirectionalEye(services: Services, annotationUID: string) {
  const display = cstAnnotation.get(annotationUID)?.display;
  if (!display) {
    return undefined;
  }
  const viewportId = services.viewportGridService.getActiveViewportId();
  const viewport = viewportId
    ? services.cornerstoneViewportService?.getCornerstoneViewport(viewportId)
    : undefined;
  return viewport && !viewport.isDestroyed ? display.forViewport(viewport) : display;
}

/** Reads the stats, the bidirectional and its eye that the header shows. */
function getHeaderStats(services: Services, segmentationId: string, segmentIndex: number) {
  const segment =
    services.segmentationService.getSegmentation(segmentationId)?.segments[segmentIndex];
  const cachedStats = segment?.cachedStats as SegmentCachedStats | undefined;
  const measurement = cachedStats?.bidirectional;
  const bidirectional =
    Number.isFinite(measurement?.value?.maxMajor) && Number.isFinite(measurement?.value?.maxMinor)
      ? measurement
      : undefined;
  return {
    namedStats: cachedStats?.namedStats,
    dimensionGroupNumber: cachedStats?.dimensionGroupNumber,
    bidirectional,
    isVisible: bidirectional
      ? (bidirectionalEye(services, bidirectional.annotationUID)?.visible ?? false)
      : false,
    readOnly: !!cstSegmentation.get(segmentationId)?.isReadOnly,
  };
}

/**
 * Custom header component for segment statistics.
 *
 * The stats and the annotation visibility live in the segmentation service and
 * in cornerstone, outside React, and the props stay the same while the hover
 * card is open. A read during render would keep the values from the moment the
 * card opened. So the header keeps a copy in state and refreshes it on
 * SEGMENTATION_MODIFIED for its segmentation (for example after "Compute Largest
 * Bidirectional") and after its own visibility toggle. The state is read once
 * per mount: a host that changes the props must remount the header (give it a
 * new key).
 */
export const CustomSegmentStatisticsHeader = ({
  segmentationId,
  segmentIndex,
}: CustomSegmentStatisticsHeaderProps) => {
  const { servicesManager, commandsManager } = useSystem();
  const { services } = servicesManager;
  const { segmentationService } = services;
  const { t } = useTranslation('SegmentationPanel');

  const [headerStats, setHeaderStats] = useState(() =>
    getHeaderStats(services, segmentationId, segmentIndex)
  );

  useEffect(() => {
    const { unsubscribe } = segmentationService.subscribe(
      segmentationService.EVENTS.SEGMENTATION_MODIFIED,
      ({ segmentationId: modifiedSegmentationId }) => {
        if (modifiedSegmentationId === segmentationId) {
          setHeaderStats(getHeaderStats(services, segmentationId, segmentIndex));
        }
      }
    );
    return unsubscribe;
  }, [services, segmentationService, segmentationId, segmentIndex]);

  const { namedStats, bidirectional, isVisible, readOnly, dimensionGroupNumber } = headerStats;

  if (!namedStats) {
    return null;
  }

  const dimensionGroup = dimensionGroupNumber ? (
    <div
      className="text-muted-foreground text-sm"
      data-cy="segment-statistics-dimension-group"
    >
      {t('Dimension group {{number}}', { number: dimensionGroupNumber })}
    </div>
  ) : null;

  if (!bidirectional) {
    if (readOnly) {
      // A measurement of a segment is an edit of it: a record gets none.
      return dimensionGroup;
    }
    return (
      <div className="-mt-2 space-y-2">
        {dimensionGroup}
        <div className="flex">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="text-primary flex items-center gap-2"
                dataCY="segment-bidirectional-compute"
                onClick={() => {
                  commandsManager.run('runSegmentBidirectional', {
                    segmentationId,
                    segmentIndex,
                  });
                }}
              >
                <Icons.ToolBidirectionalSegment className="h-5 w-5" />
                <span>{t('Compute Largest Bidirectional')}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('Add bidirectional measurement')}</TooltipContent>
          </Tooltip>
        </div>
        <Separator className="bg-input" />
      </div>
    );
  }

  const { value, unit } = bidirectional;
  const max = Math.max(value.maxMajor, value.maxMinor);
  const min = Math.min(value.maxMajor, value.maxMinor);

  return (
    <div className="-mt-2 space-y-2">
      {dimensionGroup}
      <div className="flex items-center justify-between">
        <div className="text-foreground">
          <div data-cy="segment-bidirectional-length">
            L: {roundNumber(max)} {unit}
          </div>
          <div data-cy="segment-bidirectional-width">
            W: {roundNumber(min)} {unit}
          </div>
        </div>
        <div className="flex gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className={`h-6 w-6 transition-opacity`}
                onClick={e => {
                  e.stopPropagation();
                  bidirectionalEye(services, bidirectional.annotationUID)?.setVisible(!isVisible);
                  setHeaderStats(getHeaderStats(services, segmentationId, segmentIndex));
                }}
              >
                {isVisible ? (
                  <Icons.Hide className="h-6 w-6" />
                ) : (
                  <Icons.Show className="h-6 w-6" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('Toggle visibility')}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                dataCY="segment-bidirectional-jump"
                onClick={() => {
                  commandsManager.run('jumpToMeasurement', {
                    uid: bidirectional.annotationUID,
                  });
                }}
              >
                <Icons.JumpToSlice />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('Jump to measurement')}</TooltipContent>
          </Tooltip>
        </div>
      </div>
      <Separator className="bg-input" />
    </div>
  );
};
