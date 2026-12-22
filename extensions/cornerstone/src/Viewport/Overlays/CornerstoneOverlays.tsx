// React Compiler opt-out: this file reads and mutates external cornerstone3D
// state (the enabled element, the camera, GL actors) during render and from
// imperative event handlers. The compiler's memoization assumes referential
// purity, so compiling it silently drops updates.
'use no memo';

import React, { useEffect, useState } from 'react';
import { useCustomization } from '@ohif/core';

import ViewportImageScrollbar from './ViewportImageScrollbar';
import ViewportSliceProgressScrollbar from './ViewportSliceProgressScrollbar/ViewportSliceProgressScrollbar';
import CustomizableViewportOverlay from './CustomizableViewportOverlay';
import ViewportOrientationMarkers from './ViewportOrientationMarkers';
import ViewportImageSliceLoadingIndicator from './ViewportImageSliceLoadingIndicator';

function CornerstoneOverlays(props: withAppTypes) {
  const { viewportId, element, scrollbarHeight, servicesManager } = props;
  const { cornerstoneViewportService, customizationService } = servicesManager.services;
  const [imageSliceData, setImageSliceData] = useState({
    imageIndex: 0,
    numberOfSlices: 0,
  });
  const [viewportData, setViewportData] = useState(null);
  const isScrollbarHiddenEverywhere =
    useCustomization<boolean>('viewportScrollbar.hidden') === true;

  useEffect(() => {
    const { unsubscribe } = cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
      props => {
        if (props.viewportId !== viewportId) {
          return;
        }

        setViewportData(props.viewportData);
      }
    );

    return () => {
      unsubscribe();
    };
  }, [viewportId]);

  if (!element) {
    return null;
  }

  if (viewportData) {
    const viewportInfo = cornerstoneViewportService.getViewportInfo(viewportId);

    if (viewportInfo?.viewportOptions?.customViewportProps?.hideOverlays) {
      return null;
    }
  }

  /**
   * The scrollbar is hidden on every viewport by the viewportScrollbar.hidden customization,
   * or on one viewport by its hanging protocol (viewportOptions.customViewportProps.hideScrollbar).
   * It stays mounted either way: it keeps the slice data the other overlays read up to date.
   */
  const hideScrollbar =
    isScrollbarHiddenEverywhere ||
    cornerstoneViewportService.getViewportInfo(viewportId)?.getViewportOptions()
      ?.customViewportProps?.hideScrollbar === true;

  const viewportScrollbarVariant = customizationService.getCustomization('viewportScrollbar.variant');
  const useProgressScrollbar = viewportScrollbarVariant !== 'legacy';

  return (
    <div className="noselect">
      {useProgressScrollbar ? (
        <ViewportSliceProgressScrollbar
          viewportId={viewportId}
          viewportData={viewportData}
          element={element}
          imageSliceData={imageSliceData}
          setImageSliceData={setImageSliceData}
          servicesManager={servicesManager}
          hideScrollbar={hideScrollbar}
        />
      ) : (
        <ViewportImageScrollbar
          viewportId={viewportId}
          viewportData={viewportData}
          element={element}
          imageSliceData={imageSliceData}
          setImageSliceData={setImageSliceData}
          scrollbarHeight={scrollbarHeight}
          servicesManager={servicesManager}
          hideScrollbar={hideScrollbar}
        />
      )}

      <CustomizableViewportOverlay
        imageSliceData={imageSliceData}
        viewportData={viewportData}
        viewportId={viewportId}
        servicesManager={servicesManager}
        element={element}
      />

      <ViewportImageSliceLoadingIndicator
        viewportData={viewportData}
        element={element}
      />

      <ViewportOrientationMarkers
        imageSliceData={imageSliceData}
        element={element}
        viewportData={viewportData}
        servicesManager={servicesManager}
        viewportId={viewportId}
      />
    </div>
  );
}

export default CornerstoneOverlays;
