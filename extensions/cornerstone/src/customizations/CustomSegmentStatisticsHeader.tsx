import { statisticsGroup, statsForGroup } from '../utils/segmentStatistics';
import React, { useEffect, useState } from 'react';
import { Separator, Button, Tooltip, TooltipTrigger, TooltipContent, Icons } from '@ohif/ui-next';
import { useTranslation } from 'react-i18next';
import { useSystem, utils } from '@ohif/core';

const { roundNumber } = utils;

interface CustomSegmentStatisticsHeaderProps {
  segmentationId: string;
  segmentIndex: number;
}

/** Reads the stats and the bidirectional visibility that the header shows. */
function getHeaderStats(services, segmentationId: string, segmentIndex: number) {
  const { segmentationService, viewportGridService, cornerstoneViewportService } = services;
  const id = viewportGridService.getActiveViewportId();
  const viewport = cornerstoneViewportService.getCornerstoneViewport(id);
  const view = segmentationService.getViewportDisplay(id);
  const segmentation = segmentationService.getSegmentation(segmentationId);
  const segment = segmentation?.segments[segmentIndex];
  const namedStats = statsForGroup(
    segment?.cachedStats,
    statisticsGroup(viewport, segmentation)
  )?.namedStats;
  const bidirectional = namedStats?.bidirectional;
  return {
    namedStats,
    bidirectional,
    isVisible:
      bidirectional && !!view?.inspect({ annotationUID: bidirectional.annotationUID })?.eye,
  };
}

/** The card can stay open while the active pane or its phase changes. */
export const CustomSegmentStatisticsHeader = ({
  segmentationId,
  segmentIndex,
}: CustomSegmentStatisticsHeaderProps) => {
  const { servicesManager, commandsManager } = useSystem();
  const { services } = servicesManager;
  const { segmentationService, viewportGridService } = services;
  const { t } = useTranslation('SegmentationPanel');

  const [headerStats, setHeaderStats] = useState(() =>
    getHeaderStats(services, segmentationId, segmentIndex)
  );

  useEffect(() => {
    const refresh = (event?: Event) => {
      const changed = (event as CustomEvent)?.detail?.segmentationId;
      if (changed && changed !== segmentationId) return;
      const next = getHeaderStats(services, segmentationId, segmentIndex);
      setHeaderStats(previous =>
        previous.bidirectional === next.bidirectional &&
        previous.isVisible === next.isVisible &&
        previous.namedStats === next.namedStats
          ? previous
          : next
      );
    };
    let stop: () => void;
    function followPane() {
      stop?.();
      const id = viewportGridService.getActiveViewportId();
      stop = segmentationService.subscribeToViewport(id, refresh);
      refresh();
    }
    followPane();
    const active = viewportGridService.subscribe(
      viewportGridService.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED,
      followPane
    );
    return () => {
      stop?.();
      active.unsubscribe();
    };
  }, [services, segmentationService, viewportGridService, segmentationId, segmentIndex]);

  const { namedStats, bidirectional, isVisible } = headerStats;

  if (!namedStats) {
    return null;
  }

  if (!bidirectional) {
    return (
      <div className="-mt-2 space-y-2">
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
  const maxMajor = value.maxMajor;
  const maxMinor = value.maxMinor;

  const max = Math.max(maxMajor, maxMinor);
  const min = Math.min(maxMajor, maxMinor);

  return (
    <div className="-mt-2 space-y-2">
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
                  segmentationService
                    .getViewportDisplay(viewportGridService.getActiveViewportId())
                    ?.setVisible({ annotationUID: bidirectional.annotationUID }, !isVisible);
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
                  if (bidirectional.annotationUID) {
                    commandsManager.run('jumpToMeasurement', {
                      uid: bidirectional.annotationUID,
                    });
                  }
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
