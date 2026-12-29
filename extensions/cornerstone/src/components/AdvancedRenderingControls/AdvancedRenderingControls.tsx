import { ButtonLocation, useToolbar, useViewportMousePosition, useViewportSize } from '@ohif/core';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useViewportRendering } from '../../hooks';
import classNames from 'classnames';

const mouseNearControlsRanges = {
  [ButtonLocation.TopMiddle]: { minX: 0, minY: 0, maxX: 1, maxY: 0.1 },
  [ButtonLocation.BottomMiddle]: { minX: 0, minY: 0.9, maxX: 1, maxY: 1 },
  [ButtonLocation.LeftMiddle]: { minX: 0, minY: 0, maxX: 0.1, maxY: 1 },
  [ButtonLocation.RightMiddle]: { minX: 0.9, minY: 0, maxX: 1, maxY: 1 },
};

function AdvancedRenderingControls({
  viewportId,
  location,
  buttonSection,
}: {
  viewportId: string;
  location: number;
  buttonSection: string;
}) {
  const {
    onInteraction,
    toolbarButtons,
    isItemOpen,
    isItemLocked,
    openItem,
    closeItem,
    toggleLock,
  } = useToolbar({
    buttonSection,
  });

  const mousePosition = useViewportMousePosition(viewportId);
  const { width: viewportWidth, height: viewportHeight } = useViewportSize(viewportId);
  const [isPointerOnControls, setIsPointerOnControls] = useState(false);
  const [showAllIcons, setShowAllIcons] = useState(true);
  const firstMountRef = useRef(true);
  const { hasColorbar } = useViewportRendering(viewportId);
  const [isAnItemOpen, setIsAnItemOpen] = useState(false);
  const controlsRef = useRef<HTMLDivElement>(null);
  const [buttonsLength, setButtonsLength] = useState(0);

  // The controls run along the middle of an edge of the pane: a row along the
  // top or bottom edge, a column along the left or right edge.
  const isRow = location === ButtonLocation.TopMiddle || location === ButtonLocation.BottomMiddle;
  const isColumn =
    location === ButtonLocation.LeftMiddle || location === ButtonLocation.RightMiddle;

  useEffect(() => {
    if (firstMountRef.current) {
      firstMountRef.current = false;

      const timer = setTimeout(() => {
        setShowAllIcons(false);
      }, 3000);

      return () => clearTimeout(timer);
    }
  }, []);

  // The length along the edge of the controls other than the colorbar, measured
  // again when the controls change. observe() reports the sizes it starts with.
  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) {
      return;
    }
    const buttons = (Array.from(controls.children) as HTMLElement[]).filter(
      control => !control.dataset.colorbar
    );
    const observer = new ResizeObserver(() => {
      setButtonsLength(
        buttons.reduce(
          (length, button) => length + (isColumn ? button.offsetHeight : button.offsetWidth),
          0
        )
      );
    });
    buttons.forEach(button => observer.observe(button));
    return () => observer.disconnect();
  }, [isColumn, toolbarButtons, hasColorbar]);

  // The pointer is in the band of the viewport along the controls, or on the
  // controls themselves, which can reach past the edge of a small viewport.
  const nearControlsBox = mouseNearControlsRanges[location];
  const isMouseNearControls =
    isPointerOnControls ||
    (!!nearControlsBox &&
      mousePosition.isInViewport &&
      mousePosition.isWithinNormalizedBox(nearControlsBox));

  const handleOnItemOpen = useCallback(
    (id, viewportId) => {
      openItem(id, viewportId);
      setIsAnItemOpen(true);
    },
    [openItem, setIsAnItemOpen]
  );

  const handleOnItemClose = useCallback(
    (id, viewportId) => {
      closeItem(id, viewportId);
      setIsAnItemOpen(false);
    },
    [closeItem, setIsAnItemOpen]
  );

  if (!toolbarButtons?.length) {
    return null;
  }

  if (!hasColorbar) {
    return null;
  }

  // Centered on its edge, the row or column keeps the same room at both ends,
  // 1.75rem. It clears the buttons in the corners (24px, 4px in), such as the
  // one on the left of a row that closes the colorbar, and the slice scrollbar
  // along the right edge (the 1.5rem viewport-scrollbar gutter). In a pane too
  // small for all the controls, the colorbar gives up length first, down to
  // 2.5rem, then the gaps close, and last the colorbar gives up more length (see
  // ViewportColorbar).
  const edgeLength = isRow ? viewportWidth : isColumn ? viewportHeight : 0;
  const room = `${edgeLength}px - 2 * 1.75rem`;
  const gapCount = toolbarButtons.length - 1;
  const edgeStyle = edgeLength
    ? {
        maxWidth: isRow ? `calc(${room})` : undefined,
        maxHeight: isColumn ? `calc(${room})` : undefined,
        gap: gapCount
          ? `clamp(0px, (${room} - ${buttonsLength}px - 2.5rem) / ${gapCount}, 0.5rem)`
          : undefined,
      }
    : undefined;

  return (
    <div
      ref={controlsRef}
      className={classNames('flex gap-2', isColumn ? 'flex-col' : 'flex-row')}
      style={edgeStyle}
      onMouseEnter={() => setIsPointerOnControls(true)}
      onMouseLeave={() => setIsPointerOnControls(false)}
    >
      {toolbarButtons.map(toolDef => {
        if (!toolDef) {
          return null;
        }

        const { id, Component, componentProps } = toolDef;

        // Enhanced props with state and actions - respecting viewport specificity
        const enhancedProps = {
          ...componentProps,
          isOpen: isItemOpen(id, viewportId),
          isLocked: isItemLocked(id, viewportId),
          onOpen: () => handleOnItemOpen(id, viewportId),
          onClose: () => handleOnItemClose(id, viewportId),
          onToggleLock: () => toggleLock(id, viewportId),
          viewportId,
        };

        const tool = (
          <Component
            key={id}
            id={id}
            location={location}
            onInteraction={args => {
              onInteraction({
                ...args,
                itemId: id,
                viewportId,
              });
            }}
            {...enhancedProps}
          />
        );

        // Always show all icons on first mount for 3 seconds
        // After that, always show Colorbar, show others only when mouse is at bottom
        const shouldBeVisible =
          isAnItemOpen || showAllIcons || id === 'Colorbar' || isMouseNearControls;

        return (
          <div
            key={id}
            data-colorbar={id === 'Colorbar' || undefined}
            className={classNames(
              shouldBeVisible ? 'opacity-100' : 'pointer-events-none opacity-0',
              // The colorbar may take less than its preferred length.
              id === 'Colorbar' && (isColumn ? 'flex min-h-0 flex-col' : 'min-w-0')
            )}
            style={{ transition: 'opacity 0.2s ease-in-out' }}
          >
            {tool}
          </div>
        );
      })}
    </div>
  );
}

export default AdvancedRenderingControls;
