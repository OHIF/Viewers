import React from 'react';
import { metaData } from '@cornerstonejs/core';
import type { ImageSliceData } from './sliceState';
import { ViewportOverlay, formatDICOMDate } from '@ohif/ui-next';
import { formatDICOMTime, formatNumberPrecision } from './utils';
import { utils } from '@ohif/core';
import { formatWindowLevel, getVOILUTLabel, getVOIStep } from '../../utils/voiLUTFunction';

import './CustomizableViewportOverlay.css';
import { useViewportRendering } from '../../hooks';

type InstanceMetadata = AppTypes.StudyMetadata.InstanceMetadata;

const { formatPN, formatValue } = utils;

interface OverlayItemProps {
  element: HTMLElement;
  displaySets: AppTypes.DisplaySet[];
  imageSliceData: ImageSliceData;
  servicesManager: AppTypes.ServicesManager;
  viewportId: string;
  instance: InstanceMetadata;
  customization: any;
  formatters: {
    formatPN: (val) => string;
    formatDate: (val) => string;
    formatTime: (val) => string;
    formatNumberPrecision: (val, number) => string;
  };

  // calculated values
  voi: {
    windowWidth: number;
    windowCenter: number;
    /** The VOI LUT Function in effect; undefined is LINEAR. */
    VOILUTFunction?: string;
    /** True when a VOI LUT Sequence maps the display. */
    voiLUTSequenceApplied?: boolean;
    /** The display set that the W/L values describe: the source of the pane. */
    displaySetInstanceUID?: string;
  };
  instanceNumber?: number;
  scale?: number;
}

const OverlayItemComponents = {
  'ohif.overlayItem': OverlayItem,
  'ohif.overlayItem.windowLevel': VOIOverlayItem,
  'ohif.overlayItem.zoomLevel': ZoomOverlayItem,
  'ohif.overlayItem.instanceNumber': InstanceNumberOverlayItem,
};

/**
 * Customizable Viewport Overlay
 */
function CustomizableViewportOverlay({
  element,
  displaySets,
  imageSliceData,
  viewportId,
  servicesManager,
}: {
  element: HTMLElement;
  displaySets: AppTypes.DisplaySet[];
  imageSliceData: ImageSliceData;
  viewportId: string;
  servicesManager: AppTypes.ServicesManager;
}) {
  const { customizationService, toolGroupService } = servicesManager.services;
  // The source comes first in mount order. A reformatted slice may have no
  // individual DICOM instance. In particular, never index the source series
  // with the slice number of a reformat.
  const [displaySet] = displaySets;
  // The W/L readout is the window of the source: the one that the W/L tool and
  // a VOI sync change. A layer over it, such as a parametric map or the PT of
  // a fusion, keeps its own window, which the layer controls show.
  const {
    isViewportBackgroundLight: isLight,
    windowLevel,
    VOILUTFunction,
    voiLUTSequenceApplied,
    activeDisplaySetInstanceUID,
  } = useViewportRendering(viewportId, {
    displaySetInstanceUID: displaySet?.displaySetInstanceUID,
  });
  const voi = {
    ...windowLevel,
    VOILUTFunction,
    voiLUTSequenceApplied,
    displaySetInstanceUID: activeDisplaySetInstanceUID,
  };
  const { imageId, zoom: scale } = imageSliceData;

  // Historical usage defined the overlays as separate items due to lack of
  // append functionality.  This code enables the historical usage, but
  // the recommended functionality is to append to the default values in
  // cornerstoneOverlay rather than defining individual items.
  const topLeftCustomization = customizationService.getCustomization('viewportOverlay.topLeft');
  const topRightCustomization = customizationService.getCustomization('viewportOverlay.topRight');
  const bottomLeftCustomization = customizationService.getCustomization(
    'viewportOverlay.bottomLeft'
  );
  const bottomRightCustomization = customizationService.getCustomization(
    'viewportOverlay.bottomRight'
  );

  const instance = imageId && metaData.get('instance', imageId);
  const number =
    imageId &&
    (metaData.get('generalImageModule', imageId)?.instanceNumber ?? instance?.InstanceNumber);
  const instanceNumber =
    number != null && number !== '' && Number.isFinite(Number(number)) ? Number(number) : undefined;

  function renderOverlayItem(item, props) {
    const overlayItemProps = {
      ...props,
      element,
      displaySets,
      imageSliceData,
      viewportId,
      servicesManager,
      customization: item,
      isLight,
      formatters: {
        formatPN,
        formatDate: formatDICOMDate,
        formatTime: formatDICOMTime,
        formatNumberPrecision,
      },
    };

    if (!item) {
      return null;
    }

    const { inheritsFrom } = item;
    const OverlayItemComponent = OverlayItemComponents[inheritsFrom];

    if (OverlayItemComponent) {
      return <OverlayItemComponent {...overlayItemProps} />;
    } else {
      const renderItem = customizationService.transform(item);

      if (
        renderItem &&
        typeof renderItem === 'object' &&
        'contentF' in renderItem &&
        typeof renderItem.contentF === 'function'
      ) {
        return renderItem.contentF(overlayItemProps);
      }
    }
  }

  function getContent(customization, keyPrefix) {
    const props = {
      displaySets,
      displaySet,
      instance,
      instances: displaySet?.instances,
      referenceInstance: displaySet?.instance,
      imageSliceData,
      formatters: { formatDate: formatDICOMDate },
      voi,
      scale,
      instanceNumber,
      viewportId,
      toolGroupService,
      isLight,
    };

    return (
      <>
        {customization?.map((item, index) => (
          <div key={`${keyPrefix}_${index}`}>
            {((!item?.condition || item.condition(props)) && renderOverlayItem(item, props)) ||
              null}
          </div>
        ))}
      </>
    );
  }

  return (
    <ViewportOverlay
      topLeft={getContent(topLeftCustomization, 'topLeftOverlayItem')}
      topRight={getContent(topRightCustomization, 'topRightOverlayItem')}
      bottomLeft={getContent(bottomLeftCustomization, 'bottomLeftOverlayItem')}
      bottomRight={getContent(bottomRightCustomization, 'bottomRightOverlayItem')}
      color={isLight ? 'text-neutral-dark' : 'text-neutral-light'}
      shadowClass={isLight ? 'shadow-light' : 'shadow-dark'}
    />
  );
}

function OverlayItem(props) {
  const { instance, customization = {} } = props;
  const { color, attribute, title, label, background } = customization;
  const value = customization.contentF?.(props, customization) ?? instance?.[attribute];
  const displayValue = formatValue(value);
  if (displayValue === null || displayValue === '') {
    return null;
  }
  return (
    <div
      className="overlay-item flex flex-row"
      style={{ color, background }}
      title={title}
    >
      {label ? <span className="mr-1 shrink-0">{label}</span> : null}
      <span className="ml-0 shrink-0">{displayValue}</span>
    </div>
  );
}

/**
 * Window Level / Center Overlay item
 * //
 */
function VOIOverlayItem({ voi, customization, displaySets }: OverlayItemProps) {
  const {
    windowWidth,
    windowCenter,
    VOILUTFunction,
    voiLUTSequenceApplied,
    displaySetInstanceUID,
  } = voi;
  const { title } = customization;
  if (typeof windowCenter !== 'number' || typeof windowWidth !== 'number') {
    return null;
  }
  const label = getVOILUTLabel(VOILUTFunction, voiLUTSequenceApplied);
  const step = voiLUTSequenceApplied ? undefined : getVOIStep(displaySets, displaySetInstanceUID);
  const { width, center } = formatWindowLevel(windowWidth, windowCenter, step);

  return (
    <div
      className="overlay-item flex flex-row"
      style={{ color: customization?.color }}
      title={title}
    >
      {label ? <span className="mr-1 shrink-0 opacity-[0.70]">{label}</span> : null}
      <span className="mr-0.5 shrink-0 opacity-[0.70]">W:</span>
      <span className="mr-2.5 shrink-0">{width}</span>
      <span className="mr-0.5 shrink-0 opacity-[0.70]">L:</span>
      <span className="shrink-0">{center}</span>
    </div>
  );
}

/**
 * Zoom Level Overlay item
 */
function ZoomOverlayItem({ scale, customization }: OverlayItemProps) {
  return (
    <div
      className="overlay-item flex flex-row"
      style={{ color: (customization && customization.color) || undefined }}
    >
      <span className="mr-0.5 shrink-0 opacity-[0.70]">Zoom:</span>
      <span>{scale.toFixed(2)}x</span>
    </div>
  );
}

/**
 * Instance Number Overlay Item
 */
function InstanceNumberOverlayItem({
  instanceNumber,
  imageSliceData,
  customization,
}: OverlayItemProps) {
  const { sliceIndex, numberOfSlices } = imageSliceData;
  const { title } = customization;
  if (!numberOfSlices) {
    return null;
  }

  return (
    <div
      className="overlay-item flex flex-row"
      style={{ color: (customization && customization.color) || undefined }}
      title={title}
    >
      <span>
        {instanceNumber !== undefined && instanceNumber !== null ? (
          <>
            <span className="mr-0.5 shrink-0 opacity-[0.70]">I:</span>
            <span>{`${instanceNumber} (${sliceIndex + 1}/${numberOfSlices})`}</span>
          </>
        ) : (
          `${sliceIndex + 1}/${numberOfSlices}`
        )}
      </span>
    </div>
  );
}

export default CustomizableViewportOverlay;

export { CustomizableViewportOverlay };
