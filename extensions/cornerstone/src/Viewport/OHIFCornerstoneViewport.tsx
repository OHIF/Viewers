import React, { useEffect, useRef, useState } from 'react';
import { Enums, PlanarViewport, type Types } from '@cornerstonejs/core';
import { useViewportElementRegistration } from '@ohif/core';
import { useViewportDialog } from '@ohif/ui-next';

import './OHIFCornerstoneViewport.css';
import CornerstoneOverlays from './Overlays/CornerstoneOverlays';
import CinePlayer from '../components/CinePlayer';
import OHIFViewportActionCorners from '../components/OHIFViewportActionCorners';
import ViewportMountStatus from './ViewportMountStatus';
import type { ViewportAssignment } from '../services/ViewportService/types';

type OHIFCornerstoneViewportProps = withAppTypes<{
  viewportId?: string;
  /** The grid's assignment of this pane. */
  assignment: ViewportAssignment;
  /** The source and scalar layer display sets of the pane. */
  displaySets?: AppTypes.DisplaySet[];
  viewportOptions?: AppTypes.ViewportGrid.GridViewportOptions;
  /** Protocol appearance options aligned with displaySets. */
  displaySetOptions?: Array<Record<string, unknown>>;
  dataSource?: unknown;
  viewportLabel?: string;
  isHangingProtocolLayout?: boolean;
  /** Commits this assignment to the grid, including reuse of mounted data. */
  onViewportReady?: () => void;
}>;

/** The last size observed for each mounted pane. */
const viewportDimensions = new Map<string, { width: number; height: number }>();

/**
 * The one Cornerstone viewport host of OHIF. It owns the pane element and
 * forwards the pane's assignment to `cornerstoneViewportService`, which owns
 * the rendering engine, the mount lifecycle, the tool and sync groups and the
 * presentation. A SEG, an RTSTRUCT or a parametric map opens in this host
 * like any image: the assignment names the images to show and the findings
 * policy of the pane.
 */
function OHIFCornerstoneViewport(props: OHIFCornerstoneViewportProps) {
  const {
    assignment,
    displaySets,
    viewportOptions,
    displaySetOptions,
    servicesManager,
    onViewportReady,
  } = props;
  const viewportId = props.viewportId ?? viewportOptions?.viewportId ?? assignment?.viewportId;

  if (!viewportId) {
    throw new Error('Viewport ID is required');
  }

  const { cornerstoneViewportService, customizationService, toolbarService, viewportGridService } =
    servicesManager.services;
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [enabledElement, setEnabledElement] = useState<HTMLDivElement | null>(null);
  const [scrollbarHeight, setScrollbarHeight] = useState('100px');
  const [viewportDialogState] = useViewportDialog();
  const { register, unregister } = useViewportElementRegistration(viewportId);

  // The latest callbacks, for listeners that outlive a render. The grid passes
  // new functions on every render; none of them is a reason to attach again.
  const latest = useRef({ register, unregister, onViewportReady, assignment });
  useEffect(() => {
    latest.current = { register, unregister, onViewportReady, assignment };
  });

  // The pane element joins the service when it mounts and leaves it last.
  // A plane change can switch from an acquired image to a reconstruction
  // without a new assignment. Refresh tools only on that transition, not on scroll.
  useEffect(() => {
    if (!element) {
      return;
    }
    let acquired: boolean | undefined;
    function onImage(event: Event) {
      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
      const { displaySetId, image } = (event as CustomEvent<Types.EventTypes.NewImageEventDetail>)
        .detail;
      if (
        !(viewport instanceof PlanarViewport) ||
        displaySetId !== viewport.getSourceDisplaySetId()
      ) {
        return;
      }
      if (acquired !== !!image) {
        acquired = !!image;
        if (viewportId === viewportGridService.getActiveViewportId()) {
          toolbarService.refreshToolbarState({ viewportId });
        }
      }
    }
    element.addEventListener(Enums.Events.NEW_IMAGE, onImage);
    return () => element.removeEventListener(Enums.Events.NEW_IMAGE, onImage);
  }, [element, viewportId, toolbarService, viewportGridService, cornerstoneViewportService]);

  useEffect(() => {
    if (!element) {
      return;
    }

    const attached = latest.current;
    attached.register(element);
    cornerstoneViewportService.attachElement(viewportId, element);

    return () => {
      cornerstoneViewportService.detachElement(viewportId);
      attached.unregister();
    };
  }, [element, viewportId, cornerstoneViewportService]);

  // A mount that fails is tried again only by its Retry, so the pane is ready
  // when the service commits the assignment this host shows, whoever asked.
  useEffect(() => {
    if (!element) {
      return;
    }
    const { unsubscribe } = cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_STATE_CHANGED,
      ({ viewportId: changedViewportId, status, state }) => {
        if (
          changedViewportId !== viewportId ||
          status !== 'committed' ||
          !state?.requested ||
          state.requested !== latest.current.assignment ||
          cornerstoneViewportService.getCornerstoneViewport(viewportId)?.element !== element
        ) {
          return;
        }
        setEnabledElement(element);
        latest.current.onViewportReady?.();
      }
    );
    return unsubscribe;
  }, [element, viewportId, cornerstoneViewportService]);

  // A reused viewport can already show the requested images. Its new layout
  // needs the same completion signal as a mount, even without a state change.
  useEffect(() => {
    if (!element) {
      return;
    }
    let current = true;
    const { onViewportReady } = latest.current;
    void cornerstoneViewportService
      .setViewportAssignment(viewportId, {
        assignment,
        displaySets,
        viewportOptions,
        displaySetOptions,
      })
      .then(({ status }) => {
        if (!current || (status !== 'committed' && status !== 'unchanged')) {
          return;
        }
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
        if (viewport?.element !== element) {
          return;
        }
        setEnabledElement(element);
        onViewportReady?.();
      });
    return () => {
      current = false;
    };
  }, [
    element,
    viewportId,
    assignment,
    displaySets,
    viewportOptions,
    displaySetOptions,
    cornerstoneViewportService,
  ]);

  // A pane that changes size resizes the engine once per frame. The observer
  // also reports the size it starts with, which sizes the scrollbar.
  useEffect(() => {
    if (!element) {
      return;
    }

    const resizeObserver = new ResizeObserver(entries => {
      const { width, height } = entries[0]?.contentRect ?? { width: 0, height: 0 };

      if (!(width > 0 && height > 0)) {
        return;
      }

      setScrollbarHeight(`${Math.max(0, element.clientHeight - 10)}px`);

      const previous = viewportDimensions.get(viewportId);
      if (previous?.width !== width || previous?.height !== height) {
        viewportDimensions.set(viewportId, { width, height });
        cornerstoneViewportService.resize();
      }
    });

    resizeObserver.observe(element);

    return () => {
      viewportDimensions.delete(viewportId);
      resizeObserver.disconnect();
    };
  }, [element, viewportId, cornerstoneViewportService]);

  const Notification = customizationService.getCustomization(
    'ui.notificationComponent'
  ) as React.ComponentType<Record<string, unknown>>;

  return (
    <React.Fragment>
      <div className="viewport-wrapper">
        <div
          className="cornerstone-viewport-element"
          style={{ height: '100%', width: '100%' }}
          onContextMenu={e => e.preventDefault()}
          onMouseDown={e => e.preventDefault()}
          data-viewportid={viewportId}
          ref={setElement}
        ></div>
        <CornerstoneOverlays
          viewportId={viewportId}
          element={element}
          scrollbarHeight={scrollbarHeight}
          servicesManager={servicesManager}
        />
        <ViewportMountStatus
          viewportId={viewportId}
          service={cornerstoneViewportService}
        />
        <CinePlayer
          enabledVPElement={enabledElement}
          viewportId={viewportId}
          servicesManager={servicesManager}
        />
      </div>
      {/* top offset of 24px to account for ViewportActionCorners. */}
      <div className="absolute top-[24px] w-full">
        {viewportDialogState.viewportId === viewportId && (
          <Notification
            id="viewport-notification"
            message={viewportDialogState.message}
            type={viewportDialogState.type}
            actions={viewportDialogState.actions}
            onSubmit={viewportDialogState.onSubmit}
            onOutsideClick={viewportDialogState.onOutsideClick}
            onKeyPress={viewportDialogState.onKeyPress}
          />
        )}
      </div>
      {/* The OHIFViewportActionCorners follows the viewport in the DOM so that it is naturally at a higher z-index.*/}
      <OHIFViewportActionCorners viewportId={viewportId} />
    </React.Fragment>
  );
}

export default OHIFCornerstoneViewport;
