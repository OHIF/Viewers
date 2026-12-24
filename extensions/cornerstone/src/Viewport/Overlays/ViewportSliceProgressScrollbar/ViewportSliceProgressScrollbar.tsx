import React from 'react';
import {
  SmartScrollbar,
  SmartScrollbarTrack,
  SmartScrollbarFill,
  SmartScrollbarIndicator,
  SmartScrollbarEndpoints,
} from '@ohif/ui-next';
import { useLoadedSliceBytes, useViewedSliceBytes } from './hooks';
import type { ImageSliceData } from '../sliceState';

function ViewportSliceProgressScrollbar({
  imageSliceData,
  servicesManager,
  onValueChange,
}: {
  imageSliceData: ImageSliceData;
  servicesManager: AppTypes.ServicesManager;
  onValueChange: (index: number) => void;
}) {
  const { customizationService, viewedDataService } = servicesManager.services;

  const showLoadedEndpoints =
    customizationService.getCustomization('viewportScrollbar.showLoadedEndpoints') !== false;
  const showLoadedFill =
    customizationService.getCustomization('viewportScrollbar.showLoadedFill') !== false;
  const showViewedFill =
    customizationService.getCustomization('viewportScrollbar.showViewedFill') !== false;
  const showLoadingPattern =
    customizationService.getCustomization('viewportScrollbar.showLoadingPattern') !== false;
  const viewedDwellMsRaw = customizationService.getCustomization('viewportScrollbar.viewedDwellMs');
  const loadedBatchIntervalMsRaw = customizationService.getCustomization(
    'viewportScrollbar.loadedBatchIntervalMs'
  );
  const viewedDwellMs =
    typeof viewedDwellMsRaw === 'number' && viewedDwellMsRaw >= 0 ? viewedDwellMsRaw : 0;
  const loadedBatchIntervalMs =
    typeof loadedBatchIntervalMsRaw === 'number' && loadedBatchIntervalMsRaw >= 0
      ? loadedBatchIntervalMsRaw
      : 200;

  const { numberOfSlices, sliceIndex, requestedIndex, imageIds, imageIdToIndex } = imageSliceData;
  const isFullMode = imageIds.length === numberOfSlices;
  const { bytes: loadedBytes, isFull: isFullyLoaded } = useLoadedSliceBytes({
    isFullMode,
    numberOfSlices,
    imageIds,
    imageIdToIndex,
    loadedBatchIntervalMs,
  });

  const { bytes: viewedBytes } = useViewedSliceBytes({
    isFullMode,
    numberOfSlices,
    sliceIndex,
    imageIds,
    imageIdToIndex,
    viewedDwellMs,
    viewedDataService,
  });

  const isLoading = isFullMode && showLoadingPattern ? !isFullyLoaded : false;

  if (!numberOfSlices || numberOfSlices <= 1) {
    return null;
  }

  return (
    <div
      style={{
        position: 'absolute',
        right: 0,
        top: 0,
        height: '100%',
        padding: '8px 5px',
        zIndex: 10,
      }}
    >
      <div
        style={{
          position: 'relative',
          height: '100%',
          width: '11px',
        }}
      >
        <SmartScrollbar
          className="absolute inset-0"
          value={requestedIndex || 0}
          total={numberOfSlices}
          onValueChange={onValueChange}
          isLoading={isLoading}
          enableKeyboardNavigation={false}
          aria-label="Image navigation scrollbar"
          indicator={
            customizationService.getCustomization('viewportScrollbar.indicator') as
              | Record<string, unknown>
              | undefined
          }
        >
          <SmartScrollbarTrack>
            {isFullMode && showLoadedFill && (
              <SmartScrollbarFill
                marked={loadedBytes}
                className="bg-neutral/25"
                loadingClassName="bg-neutral/50"
              />
            )}
            {isFullMode && showViewedFill && (
              <SmartScrollbarFill
                marked={viewedBytes}
                className="bg-primary/35"
                loadingClassName="bg-primary/35"
              />
            )}
          </SmartScrollbarTrack>
          <SmartScrollbarIndicator />
          {isFullMode && showLoadedEndpoints && <SmartScrollbarEndpoints marked={loadedBytes} />}
        </SmartScrollbar>
      </div>
    </div>
  );
}

export default ViewportSliceProgressScrollbar;
