import { Enums as csEnums, eventTarget } from '@cornerstonejs/core';
import {
  annotation as cstAnnotation,
  Enums as csToolsEnums,
  segmentation as cstSegmentation,
  type Types as cstTypes,
} from '@cornerstonejs/tools';
import React, { useEffect, useState } from 'react';
import { Separator, Button, Tooltip, TooltipTrigger, TooltipContent, Icons } from '@ohif/ui-next';
import { useTranslation } from 'react-i18next';
import { useSystem, utils } from '@ohif/core';

import {
  isBidirectionalOutdated,
  subscribeToOutdatedBidirectionals,
} from '../utils/outdatedBidirectionals';
import { getShownDimensionGroup } from '../utils/shownDimensionGroup';
import {
  getBidirectionalMeasurement,
  getSegmentBidirectionalAnnotations,
  withBidirectionalStats,
  type SegmentBidirectionalStat,
  type SegmentCachedStats,
} from '../utils/updateSegmentationStats';

const { roundNumber } = utils;

interface CustomSegmentStatisticsHeaderProps {
  segmentationId: string;
  segmentIndex: number;
}

type Services = AppTypes.Services;

/** The active pane, where the commands of the header act. */
function getActivePane({ viewportGridService, cornerstoneViewportService }: Services) {
  const viewportId = viewportGridService.getActiveViewportId();
  const viewport = viewportId
    ? cornerstoneViewportService.getCornerstoneViewport(viewportId)
    : undefined;
  return viewport && !viewport.isDestroyed ? viewport : undefined;
}

type Pane = ReturnType<typeof getActivePane>;

/** The eye of the bidirectional measurement in the active pane, or its shared eye. */
function bidirectionalEye(pane: Pane, annotationUID: string) {
  const display = cstAnnotation.get(annotationUID)?.display;
  return display && pane ? display.forViewport(pane) : display;
}

/** The dimension group that the pane shows of a 4D display set. */
function shownGroupOf({ displaySetService }: Services, pane: Pane, displaySetId?: string) {
  const volumeId = displaySetId
    ? displaySetService.getDisplaySetByUID(displaySetId)?.volumeId
    : undefined;
  return getShownDimensionGroup(pane, { displaySetId, volumeId });
}

/**
 * The bidirectional of a segment to show for the pane, and its dimension group.
 *
 * A segment can have a line on each series, and on each dimension group of a 4D one, which only
 * a pane that shows that group draws. Those of other groups do not count. Of the rest an outdated
 * one comes first, whichever series it is on: it blocks the measurement CSV, and the card is where
 * the reader measures it again. A jump to it leaves the active pane active, so the pane does not
 * tell which line the reader is after. Then comes the line on the series of the pane, the series
 * below first, as the commands do, and then the one measured last.
 *
 * The statistics keep the values of the line measured last. Those of another line are on its
 * annotation. After the axes move, keep the outdated line's ID until a pane draws it and its
 * measurements are available.
 */
function getBidirectionalOfPane(
  services: Services,
  pane: Pane,
  lines: cstTypes.Annotation[],
  measuredLast: SegmentBidirectionalStat | undefined
): { annotationUID?: string; bidirectional?: SegmentBidirectionalStat; groupNumber?: number } {
  const inGroup = lines.filter(
    ({ metadata: { dimensionGroupNumber, displaySetId } }) =>
      !dimensionGroupNumber || dimensionGroupNumber === shownGroupOf(services, pane, displaySetId)
  );
  const last = inGroup.find(({ annotationUID }) => annotationUID === measuredLast?.annotationUID);
  const shown = pane ? services.cornerstoneViewportService.getViewportDisplaySets(pane.id) : [];
  const ordered = [
    ...shown.flatMap(({ displaySetInstanceUID }) =>
      inGroup.filter(({ metadata }) => metadata.displaySetId === displaySetInstanceUID)
    ),
    ...(last ? [last] : []),
    ...[...inGroup].reverse(),
  ];
  const line =
    ordered.find(({ annotationUID }) => isBidirectionalOutdated(annotationUID)) ?? ordered[0];
  if (!line) {
    return {};
  }
  const { annotationUID } = line;
  const groupNumber = line.metadata.dimensionGroupNumber;
  if (line === last) {
    return { annotationUID, bidirectional: measuredLast, groupNumber };
  }
  if (!measuredLast && !groupNumber) {
    // The values were taken away, as after a calibration of the image, until a pane measures the
    // line again. Its annotation still has those of the old calibration.
    return { annotationUID };
  }
  const measurement = getBidirectionalMeasurement(annotationUID, pane);
  const { bidirectional } = withBidirectionalStats(undefined, annotationUID, measurement) ?? {};
  return { annotationUID, bidirectional, groupNumber };
}

/** Reads the stats, the bidirectional and its eye that the header shows. */
function getHeaderStats(services: Services, segmentationId: string, segmentIndex: number) {
  const segmentation = services.segmentationService.getSegmentation(segmentationId);
  const cachedStats = segmentation?.segments[segmentIndex]?.cachedStats as
    | SegmentCachedStats
    | undefined;
  const pane = getActivePane(services);
  const lines = getSegmentBidirectionalAnnotations(segmentationId, segmentIndex);
  const {
    annotationUID,
    bidirectional: measurement,
    groupNumber,
  } = getBidirectionalOfPane(services, pane, lines, cachedStats?.bidirectional);
  const bidirectional =
    Number.isFinite(measurement?.value?.maxMajor) && Number.isFinite(measurement?.value?.maxMinor)
      ? measurement
      : undefined;
  const isOutdated = !!annotationUID && isBidirectionalOutdated(annotationUID);
  const isShown = !!bidirectional || isOutdated;
  return {
    /** Without statistics, as where the site turned them off, there can still be a bidirectional. */
    isEmpty: !cachedStats?.namedStats && !cachedStats?.bidirectional && !lines.length,
    dimensionGroupNumber: cachedStats?.dimensionGroupNumber,
    bidirectional,
    /** The bidirectional to show, also one that is outdated and has no size yet. */
    bidirectionalUID: isShown ? annotationUID : undefined,
    /** The segment changed since: the values of the bidirectional are not its size any more. */
    isOutdated,
    /** The dimension group of the bidirectional, or the one that "Compute" would measure. */
    bidirectionalGroupNumber: isShown
      ? groupNumber
      : shownGroupOf(services, pane, segmentation?.source?.displaySetId),
    isVisible: isShown ? (bidirectionalEye(pane, annotationUID)?.visible ?? false) : false,
    readOnly: !!cstSegmentation.get(segmentationId)?.isReadOnly,
    paneElement: pane?.element,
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
 * Bidirectional"), after its own visibility toggle, and when the bidirectional to
 * show can be another one: the active pane shows another image, dimension group
 * or display set, another pane is active, or an annotation of the segment
 * changed, became outdated or is right again. The state is read once per mount: a
 * host that changes the props must remount the header (give it a new key).
 */
export const CustomSegmentStatisticsHeader = ({
  segmentationId,
  segmentIndex,
}: CustomSegmentStatisticsHeaderProps) => {
  const { servicesManager, commandsManager } = useSystem();
  const { services } = servicesManager;
  const { segmentationService, viewportGridService, cornerstoneViewportService } = services;
  const { t } = useTranslation('SegmentationPanel');

  const [headerStats, setHeaderStats] = useState(() =>
    getHeaderStats(services, segmentationId, segmentIndex)
  );

  const { paneElement } = headerStats;

  useEffect(() => {
    const refresh = () => setHeaderStats(getHeaderStats(services, segmentationId, segmentIndex));
    const isOfSegment = (annotation?: cstTypes.Annotation) =>
      annotation?.metadata?.segmentationId === segmentationId &&
      annotation.metadata.segmentIndex === segmentIndex;
    const onAnnotationChanged = (evt: Event) => {
      if (
        isOfSegment((evt as CustomEvent<{ annotation?: cstTypes.Annotation }>).detail.annotation)
      ) {
        refresh();
      }
    };

    const { ACTIVE_VIEWPORT_ID_CHANGED, VIEWPORTS_READY } = viewportGridService.EVENTS;
    const subscriptions = [
      segmentationService.subscribe(
        segmentationService.EVENTS.SEGMENTATION_MODIFIED,
        ({ segmentationId: modifiedSegmentationId }) => {
          if (modifiedSegmentationId === segmentationId) {
            refresh();
          }
        }
      ),
      viewportGridService.subscribe(ACTIVE_VIEWPORT_ID_CHANGED, refresh),
      viewportGridService.subscribe(VIEWPORTS_READY, refresh),
      cornerstoneViewportService.subscribe(
        cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
        refresh
      ),
    ];
    // A volume tells its new dimension group. In a stack it comes with the image.
    const { NEW_IMAGE, VIEWPORT_DIMENSION_GROUP_CHANGED } = csEnums.Events;
    const paneEvents = [NEW_IMAGE, VIEWPORT_DIMENSION_GROUP_CHANGED];
    const { ANNOTATION_MODIFIED, ANNOTATION_REMOVED } = csToolsEnums.Events;
    const annotationEvents = [ANNOTATION_MODIFIED, ANNOTATION_REMOVED];
    paneEvents.forEach(name => paneElement?.addEventListener(name, refresh));
    annotationEvents.forEach(name => eventTarget.addEventListener(name, onAnnotationChanged));
    const unsubscribeFromOutdated = subscribeToOutdatedBidirectionals(annotationUIDs => {
      if (annotationUIDs.some(uid => isOfSegment(cstAnnotation.state.getAnnotation(uid)))) {
        refresh();
      }
    });

    return () => {
      unsubscribeFromOutdated();
      subscriptions.forEach(({ unsubscribe }) => unsubscribe());
      paneEvents.forEach(name => paneElement?.removeEventListener(name, refresh));
      annotationEvents.forEach(name => eventTarget.removeEventListener(name, onAnnotationChanged));
    };
  }, [
    services,
    segmentationService,
    viewportGridService,
    cornerstoneViewportService,
    segmentationId,
    segmentIndex,
    paneElement,
  ]);

  const {
    isEmpty,
    bidirectional,
    bidirectionalGroupNumber,
    bidirectionalUID,
    isOutdated,
    isVisible,
    readOnly,
    dimensionGroupNumber,
  } = headerStats;

  if (isEmpty) {
    return null;
  }

  const statisticsGroup = dimensionGroupNumber ? (
    <div
      className="text-muted-foreground text-sm"
      data-cy="segment-statistics-dimension-group"
    >
      {t('Dimension group {{number}}', { number: dimensionGroupNumber })}
    </div>
  ) : null;
  // The statistics can be of another group than the pane shows, as until those of a new group
  // are in. Then each part of the card names its own.
  const bidirectionalGroup =
    bidirectionalGroupNumber && bidirectionalGroupNumber !== dimensionGroupNumber ? (
      <div
        className="text-muted-foreground text-sm"
        data-cy="segment-bidirectional-dimension-group"
      >
        {t('Dimension group {{number}}', { number: bidirectionalGroupNumber })}
      </div>
    ) : null;

  // A measurement of a segment is an edit of it: a record gets none.
  const compute = readOnly ? null : (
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
  );

  if (!bidirectionalUID) {
    if (!compute) {
      return statisticsGroup;
    }
    return (
      <div className="-mt-2 space-y-2">
        {bidirectionalGroup ?? statisticsGroup}
        {compute}
        <Separator className="bg-input" />
        {bidirectionalGroup && statisticsGroup}
      </div>
    );
  }

  const { value, unit } = bidirectional ?? {};

  return (
    <div className="-mt-2 space-y-2">
      {bidirectionalGroup ?? statisticsGroup}
      <div className="flex items-center justify-between">
        {isOutdated ? (
          <div
            className="text-muted-foreground"
            data-cy="segment-bidirectional-outdated"
          >
            {t('Segment changed')}
          </div>
        ) : (
          <div className="text-foreground">
            <div data-cy="segment-bidirectional-length">
              L: {roundNumber(value && Math.max(value.maxMajor, value.maxMinor))} {unit}
            </div>
            <div data-cy="segment-bidirectional-width">
              W: {roundNumber(value && Math.min(value.maxMajor, value.maxMinor))} {unit}
            </div>
          </div>
        )}
        <div className="flex gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className={`h-6 w-6 transition-opacity`}
                onClick={e => {
                  e.stopPropagation();
                  bidirectionalEye(getActivePane(services), bidirectionalUID)?.setVisible(
                    !isVisible
                  );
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
                    uid: bidirectionalUID,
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
      {isOutdated && compute}
      <Separator className="bg-input" />
      {bidirectionalGroup && statisticsGroup}
    </div>
  );
};
