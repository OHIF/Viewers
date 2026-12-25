import React, { useSyncExternalStore } from 'react';
import { useSystem } from '@ohif/core';
import ViewportColorbar, { isHorizontal } from './ViewportColorbar';
import useViewportRendering from '../../hooks/useViewportRendering';
import { useViewportDisplaySets } from '../../hooks/useViewportDisplaySets';
type ViewportColorbarsContainerProps = {
  viewportId: string;
  location: number;
};

/**
 * Container component that manages multiple colorbars for a viewport
 * It interacts with the colorbarService to get/set colorbar states
 */
function ViewportColorbarsContainer({ viewportId, location }: ViewportColorbarsContainerProps) {
  const { servicesManager } = useSystem();
  const { colorbarService, customizationService, displaySetService } = servicesManager.services;
  const { viewportDisplaySets, backgroundDisplaySet, foregroundDisplaySets } =
    useViewportDisplaySets(viewportId);
  const { colorbarPosition: position, opacity } = useViewportRendering(viewportId, {
    location,
  });

  const colorbarCustomization = customizationService.getCustomization('cornerstone.colorbar');
  const tickPosition = colorbarCustomization?.colorbarTickPosition;
  const colorbars =
    useSyncExternalStore(
      notify => colorbarService.subscribe(colorbarService.EVENTS.STATE_CHANGED, notify).unsubscribe,
      () => colorbarService.getViewportColorbar(viewportId)
    ) ?? [];

  if (!colorbars.length) {
    return null;
  }

  const isSingleViewport = viewportDisplaySets.length === 1;
  const horizontal = isHorizontal(position);
  const showFullList = isSingleViewport || !horizontal;

  const colorbarsToUse = showFullList
    ? colorbars
    : colorbars.filter(({ displaySetInstanceUID }) => {
        const { displaySetInstanceUID: dsUID } =
          displaySetService.getDisplaySetByUID(displaySetInstanceUID) ?? {};

        // Default the fused (horizontal) colorbar to the foreground (e.g. the PT
        // in a PET/CT fusion), which is the meaningful layer. Only fall back to
        // the background (CT) colorbar when the foreground has been explicitly
        // faded to zero opacity. Previously a null/undefined opacity (e.g. before
        // the hook resolved it) also fell through to the background, so the
        // colorbar would flicker between CT and PT depending on timing.
        const targetUID =
          opacity === 0
            ? backgroundDisplaySet?.displaySetInstanceUID
            : foregroundDisplaySets.at(-1)?.displaySetInstanceUID;

        return dsUID === targetUID;
      });

  return (
    <div
      // Vertical bars share the height of the slot that the column of controls
      // leaves them (see AdvancedRenderingControls).
      className={horizontal ? undefined : 'flex min-h-0 flex-col'}
      style={{
        pointerEvents: 'auto',
      }}
    >
      <div
        className={
          horizontal
            ? 'flex h-full flex-col items-center justify-center'
            : 'flex h-full min-h-0 flex-col items-center justify-center'
        }
        style={{ pointerEvents: 'auto' }}
      >
        {colorbarsToUse.map(colorbarInfo => {
          const { colorbar, displaySetInstanceUID } = colorbarInfo;
          return (
            <ViewportColorbar
              key={`colorbar-${viewportId}-${displaySetInstanceUID}`}
              viewportId={viewportId}
              displaySetInstanceUID={displaySetInstanceUID}
              colormaps={colorbar.colormaps}
              activeColormapName={colorbar.activeColormapName}
              position={position}
              tickPosition={tickPosition}
              tickStyles={colorbarCustomization?.tickStyles}
              numColorbars={colorbars.length}
            />
          );
        })}
      </div>
    </div>
  );
}

export default ViewportColorbarsContainer;
