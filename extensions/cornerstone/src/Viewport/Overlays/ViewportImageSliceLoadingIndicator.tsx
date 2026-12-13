import React, { useEffect, useState } from 'react';
import { Enums, getEnabledElement } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';
import { isPlanarViewport } from '../../utils/viewportTypeGuards';
import { getViewportDataShape } from '../../utils/viewportDataShape';

/**
 * The planar viewport of an element whose data OHIF mounted as a stack, which
 * loads an image at each scroll, or undefined when the element shows something
 * else (volumes, a video) or nothing yet.
 */
function getStackViewport(element: HTMLDivElement, viewportData): PlanarViewport | undefined {
  const viewport = getEnabledElement(element)?.viewport;

  if (!isPlanarViewport(viewport) || getViewportDataShape(viewportData) !== 'stack') {
    return undefined;
  }

  return viewport;
}

function ViewportImageSliceLoadingIndicator({ viewportData, element }) {
  const [notice, setNotice] = useState<'loading' | 'error' | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { Events, ViewportStatus } = Enums;

    // A request can return to the same index, and a failed load can leave
    // the old frame on screen. Follow the source, including on a redraw.
    const update = () => {
      const status = getStackViewport(element, viewportData)?.viewportStatus;
      if (status === ViewportStatus.LOADING) {
        if (timer === undefined) {
          timer = setTimeout(() => setNotice('loading'), 50);
        }
        return;
      }
      clearTimeout(timer);
      timer = undefined;
      setNotice(status === ViewportStatus.LOAD_FAILED ? 'error' : null);
    };

    const events = [Events.CAMERA_MODIFIED, Events.IMAGE_RENDERED, Events.NEW_IMAGE];
    events.forEach(event => element.addEventListener(event, update));
    update();

    return () => {
      clearTimeout(timer);
      events.forEach(event => element.removeEventListener(event, update));
    };
  }, [element, viewportData]);

  if (!notice) {
    return null;
  }

  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black opacity-50">
      <p
        className="text-highlight text-xl font-light"
        role="status"
      >
        {notice === 'error' ? 'Error Loading Image' : 'Loading...'}
      </p>
    </div>
  );
}

export default ViewportImageSliceLoadingIndicator;
