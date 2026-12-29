import React, { useEffect, useState } from 'react';
import { utilities } from '@cornerstonejs/tools';
import { useSystem, useViewportElement, useViewportSize } from '@ohif/core';
import {
  ColorbarPositionType,
  TickPositionType,
  TickStyleType,
  ContainerStyleType,
} from '../../types/Colorbar';

const { ViewportColorbar: CornerstoneViewportColorbar } = utilities.voi.colorbar;

type ColorbarProps = {
  viewportId: string;
  displaySetInstanceUID: string;
  colormap?: any;
  colormaps: any[];
  activeColormapName: string;
  position: ColorbarPositionType;
  tickPosition: TickPositionType;
  tickStyles?: TickStyleType;
  containerStyles?: ContainerStyleType;
  numColorbars: number;
};

export const isHorizontal = (position: ColorbarPositionType): boolean =>
  position === 'top' || position === 'bottom';

// Cornerstone requires tick labels to sit on a long edge of the bar.
function tickSide(position: ColorbarPositionType, preferred?: TickPositionType) {
  const { Top, Bottom, Left, Right } = utilities.voi.colorbar.Enums.ColorbarRangeTextPosition;
  if (isHorizontal(position)) {
    if (preferred === 'top') return Top;
    if (preferred === 'bottom') return Bottom;
    return position === 'top' ? Bottom : Top;
  }
  if (preferred === 'left') return Left;
  if (preferred === 'right') return Right;
  return position === 'left' ? Right : Left;
}

/**
 * ViewportColorbar Component
 * A React wrapper for the cornerstone ViewportColorbar that adds a close button
 * positioned appropriately based on the colorbar position.
 */
function ViewportColorbar({
  viewportId,
  displaySetInstanceUID,
  colormaps,
  activeColormapName,
  position,
  tickPosition,
  tickStyles,
  numColorbars,
}: ColorbarProps) {
  // State rather than a ref: the component renders null until useViewportSize
  // reports a size, so the container node does not exist on the first pass. A
  // ref would leave the effect below with nothing to attach to and no
  // dependency that changes once the node appears - it would only ever retry if
  // some unrelated dependency happened to churn. Storing the node in state makes
  // its arrival a dependency change, so the colorbar is created deterministically.
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const { servicesManager } = useSystem();
  const { customizationService } = servicesManager.services;
  const viewportElement = useViewportElement<HTMLDivElement>(viewportId);
  const { height, width } = useViewportSize(viewportId);

  // Memoize colorbar customization to prevent rerenders from unrelated customization changes
  const colorbarCustomization = customizationService.getCustomization('cornerstone.colorbar');

  const positionTickStyles = colorbarCustomization?.positionTickStyles?.[position];

  const appropriateTickPosition = tickSide(position, positionTickStyles?.position ?? tickPosition);

  const positionStylesFromConfig = colorbarCustomization?.positionStyles?.[position] || {};

  const colorbarId = `Colorbar-${viewportId}-${displaySetInstanceUID}`;

  useEffect(() => {
    if (!containerEl || !colormaps || !activeColormapName) {
      return;
    }

    if (!viewportElement || !colormaps?.length) {
      return;
    }

    const mergedTickStyles = {
      ...(colorbarCustomization?.tickStyles || {}),
      ...(positionTickStyles?.style || {}),
      ...(tickStyles || {}),
    };

    const csColorbar = new CornerstoneViewportColorbar({
      id: colorbarId,
      element: viewportElement,
      container: containerEl,
      colormaps: colormaps,
      activeColormapName: activeColormapName,
      // This widget still names its display-set selector volumeId in 6.0.
      volumeId: displaySetInstanceUID,
      ticks: {
        position: appropriateTickPosition,
        style: mergedTickStyles,
      },
    });

    return () => {
      if (csColorbar) {
        csColorbar.destroy();
      }
    };
  }, [
    viewportId,
    displaySetInstanceUID,
    colormaps,
    activeColormapName,
    colorbarId,
    appropriateTickPosition,
    colorbarCustomization,
    positionTickStyles,
    tickStyles,
    viewportElement,
    containerEl,
  ]);

  if (!height || !width) {
    return null;
  }

  const horizontal = isHorizontal(position);

  return (
    <div
      id={`colorbar-container-${viewportId}-${displaySetInstanceUID}`}
      ref={setContainerEl}
      style={{
        position: 'relative',
        zIndex: 1000,
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        pointerEvents: 'auto',
        // A horizontal bar takes two fifths of the pane; a vertical one takes a
        // third, or a quarter when two share the column. A bar takes less when
        // the controls around it leave it a smaller slot, as they keep clear of
        // the scrollbar and the corners of a small pane (see
        // AdvancedRenderingControls), but never less than 20px: a horizontal bar
        // is 20px tall and a vertical one 17px wide, and Cornerstone draws a bar
        // that is narrower than it is tall as a vertical one.
        width: horizontal ? width / 2.5 : undefined,
        maxWidth: horizontal ? '100%' : undefined,
        minWidth: horizontal ? '20px' : '17px',
        minHeight: '20px',
        // A horizontal bar takes the height of its min-height: sometimes flex
        // items with min-height need a starting point for its height calculation.
        height: horizontal ? '1px' : numColorbars === 1 ? height / 3 : height / 4,
        ...positionStylesFromConfig,
      }}
    ></div>
  );
}

export default ViewportColorbar;
