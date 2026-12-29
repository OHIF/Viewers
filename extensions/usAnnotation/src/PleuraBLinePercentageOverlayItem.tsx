import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { UltrasoundPleuraBLineTool } from '@cornerstonejs/tools';

import { getShowPercentage, subscribeToShowPercentage } from './PleuraBlinePercentage';
import { subscribeToPleuraBLineChanges } from './subscribeToPleuraBLineChanges';

type OverlayItemProps = {
  viewportId: string;
  /** The image the viewport shows; a new image computes the percentage again. */
  imageId?: string;
  servicesManager: AppTypes.ServicesManager;
};

/**
 * The share of the pleura that the B-lines cover on the image the viewport
 * shows, as the overlay text: N/A when the viewport has no pleura B-line tool
 * or the fan of the image is unknown. Only the lines that the viewport shows
 * count: a hidden line does not.
 */
function getPercentageText(servicesManager: AppTypes.ServicesManager, viewportId: string): string {
  const { toolGroupService, cornerstoneViewportService } = servicesManager.services;
  const tool = toolGroupService
    .getToolGroupForViewport(viewportId)
    ?.getToolInstance(UltrasoundPleuraBLineTool.toolName) as UltrasoundPleuraBLineTool | undefined;
  const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
  const percentage = tool && viewport ? tool.calculateBLinePleuraPercentage(viewport) : undefined;
  return percentage === undefined
    ? 'B-Line/Pleura : N/A'
    : `B-Line/Pleura : ${percentage.toFixed(2)} %`;
}

/**
 * The B-line/pleura percentage of one viewport. It follows the pleura B-line
 * annotations and their eyes, the image the viewport shows, and the "Show
 * pleura percentage" setting of the panel.
 */
function PleuraBLinePercentage({ viewportId, imageId, servicesManager }: OverlayItemProps) {
  const visible = useSyncExternalStore(subscribeToShowPercentage, getShowPercentage);
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    const update = () => setText(getPercentageText(servicesManager, viewportId));
    update();
    return subscribeToPleuraBLineChanges(update);
  }, [servicesManager, viewportId, imageId]);

  if (!visible || !text) {
    return null;
  }

  return (
    <div className="overlay-item flex flex-row" title="BLinePleuraPercentage">
      <span className="ml-0 shrink-0">{text}</span>
    </div>
  );
}

/**
 * A `viewportOverlay.*` item that shows the B-line/pleura percentage on the
 * ultrasound images of a viewport.
 */
export const pleuraBLinePercentageOverlayItem = {
  id: 'BLinePleuraPercentage',
  title: 'BLinePleuraPercentage',
  condition: ({ referenceInstance }) => !!referenceInstance?.Modality?.includes('US'),
  contentF: ({ viewportId, imageSliceData, servicesManager }) => (
    <PleuraBLinePercentage
      viewportId={viewportId}
      imageId={imageSliceData?.imageId}
      servicesManager={servicesManager}
    />
  ),
};
