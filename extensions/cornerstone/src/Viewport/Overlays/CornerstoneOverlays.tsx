import React, { useSyncExternalStore } from 'react';
import { PlanarViewport, VideoViewport, VolumeViewport3D, utilities } from '@cornerstonejs/core';
import { ImageScrollbar, useViewportGrid } from '@ohif/ui-next';
import { useViewportDisplaySets } from '../../hooks/useViewportDisplaySets';
import ViewportSliceProgressScrollbar from './ViewportSliceProgressScrollbar';
import CustomizableViewportOverlay from './CustomizableViewportOverlay';
import ViewportOrientationMarkers from './ViewportOrientationMarkers';
import { observeSlice, type ImageViewport } from './sliceState';

type Props = {
  viewportId: string;
  element: HTMLDivElement;
  scrollbarHeight: string;
  servicesManager: AppTypes.ServicesManager;
};

export default function CornerstoneOverlays(props: Props) {
  const { viewportId, element } = props;
  const [{ viewports }] = useViewportGrid();
  const { viewport, viewportDisplaySets } = useViewportDisplaySets(viewportId);
  const options = viewports.get(viewportId)?.viewportOptions?.customViewportProps;
  if (
    !element ||
    options?.hideOverlays ||
    !viewportDisplaySets.length ||
    !(
      viewport instanceof PlanarViewport ||
      viewport instanceof VideoViewport ||
      viewport instanceof VolumeViewport3D
    ) ||
    viewport.element !== element
  ) {
    return null;
  }
  return (
    <ImageOverlays
      {...props}
      displaySets={viewportDisplaySets}
      viewport={viewport}
    />
  );
}

function ImageOverlays({
  viewport,
  viewportId,
  element,
  scrollbarHeight,
  servicesManager,
  displaySets,
}: Props & { viewport: ImageViewport; displaySets: AppTypes.DisplaySet[] }) {
  const { customizationService, cineService } = servicesManager.services;
  const store = observeSlice(viewport);
  const imageSliceData = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { requestedIndex, numberOfSlices, directions } = imageSliceData;
  const isLight = utilities.isEqual(viewport.defaultOptions?.background ?? [0, 0, 0], [1, 1, 1]);
  const variant = customizationService.getCustomization('viewportScrollbar.variant');

  function navigate(index: number) {
    if (viewport instanceof VolumeViewport3D || viewport.isDestroyed) {
      return;
    }
    if (cineService.getState().isCineEnabled) {
      cineService.stopClip(element, { viewportId });
      cineService.setCine({ id: viewportId, isPlaying: false, frameRate: undefined });
    }
    utilities.jumpToSlice(viewport.element, { imageIndex: index, debounceLoading: true });
  }

  return (
    <div className="noselect">
      {numberOfSlices > 1 &&
        (variant === 'legacy' ? (
          <ImageScrollbar
            onChange={navigate}
            max={numberOfSlices - 1}
            height={scrollbarHeight}
            value={requestedIndex}
          />
        ) : (
          <ViewportSliceProgressScrollbar
            imageSliceData={imageSliceData}
            onValueChange={navigate}
            servicesManager={servicesManager}
          />
        ))}
      <CustomizableViewportOverlay
        imageSliceData={imageSliceData}
        displaySets={displaySets}
        viewportId={viewportId}
        servicesManager={servicesManager}
        element={element}
      />
      <ViewportOrientationMarkers
        directions={directions}
        isLight={isLight}
      />
    </div>
  );
}
