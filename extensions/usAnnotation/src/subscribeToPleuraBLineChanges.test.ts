import { act, render } from '@testing-library/react';
import { eventTarget, triggerEvent } from '@cornerstonejs/core';
import { Enums as csToolsEnums, UltrasoundPleuraBLineTool } from '@cornerstonejs/tools';

import { subscribeToPleuraBLineChanges } from './subscribeToPleuraBLineChanges';
import { pleuraBLinePercentageOverlayItem } from './PleuraBLinePercentageOverlayItem';
import { setShowPercentage } from './PleuraBlinePercentage';

const { Events } = csToolsEnums;

const line = (toolName = UltrasoundPleuraBLineTool.toolName) => ({
  annotationUID: `${toolName}-1`,
  metadata: { toolName },
  data: {},
});

describe('subscribeToPleuraBLineChanges', () => {
  it('calls back for the pleura lines and B-lines, not for other annotations', () => {
    const callback = jest.fn();
    const unsubscribe = subscribeToPleuraBLineChanges(callback);

    for (const name of [
      Events.ANNOTATION_ADDED,
      Events.ANNOTATION_COMPLETED,
      Events.ANNOTATION_MODIFIED,
      Events.ANNOTATION_REMOVED,
    ]) {
      triggerEvent(eventTarget, name, { annotation: line() });
      triggerEvent(eventTarget, name, { annotation: line('Length') });
    }
    expect(callback).toHaveBeenCalledTimes(4);

    // A restore of several annotations names them all.
    triggerEvent(eventTarget, Events.ANNOTATIONS_ADDED, { annotations: [line('Length')] });
    triggerEvent(eventTarget, Events.ANNOTATIONS_ADDED, {
      annotations: [line('Length'), line()],
    });
    expect(callback).toHaveBeenCalledTimes(5);

    unsubscribe();
    triggerEvent(eventTarget, Events.ANNOTATION_MODIFIED, { annotation: line() });
    expect(callback).toHaveBeenCalledTimes(5);
  });

  it('calls back when an eye or the display of a viewport changes', () => {
    const callback = jest.fn();
    const unsubscribe = subscribeToPleuraBLineChanges(callback);

    triggerEvent(eventTarget, Events.ANNOTATION_VISIBILITY_CHANGE, {
      lastHidden: ['uid'],
      lastVisible: [],
      hidden: ['uid'],
    });
    triggerEvent(eventTarget, Events.DISPLAY_MODIFIED, { viewportId: 'default' });
    expect(callback).toHaveBeenCalledTimes(2);

    unsubscribe();
    triggerEvent(eventTarget, Events.DISPLAY_MODIFIED, {});
    expect(callback).toHaveBeenCalledTimes(2);
  });
});

describe('pleuraBLinePercentageOverlayItem', () => {
  /** A viewport whose tool gives the percentage of `shown`, as Cornerstone counts what it shows. */
  function renderOverlay(shown: { percentage?: number }) {
    const viewport = { id: 'default' };
    const tool = { calculateBLinePleuraPercentage: jest.fn(() => shown.percentage) };
    const servicesManager = {
      services: {
        toolGroupService: {
          getToolGroupForViewport: () => ({ getToolInstance: () => tool }),
        },
        cornerstoneViewportService: { getCornerstoneViewport: () => viewport },
      },
    };
    return render(
      pleuraBLinePercentageOverlayItem.contentF({
        viewportId: 'default',
        imageSliceData: { imageId: 'wadors:/frames/1' },
        servicesManager,
      })
    );
  }

  afterEach(() => act(() => setShowPercentage(true)));

  it('follows an eye that hides a B-line', () => {
    const shown = { percentage: 50 };
    const { container } = renderOverlay(shown);
    expect(container.textContent).toBe('B-Line/Pleura : 50.00 %');

    // Hiding a B-line changes what the viewport shows, and so its percentage.
    shown.percentage = 25;
    act(() => {
      triggerEvent(eventTarget, Events.ANNOTATION_VISIBILITY_CHANGE, {
        lastHidden: ['b-line'],
        lastVisible: [],
        hidden: ['b-line'],
      });
    });
    expect(container.textContent).toBe('B-Line/Pleura : 25.00 %');
  });

  it('follows a redo that brings a B-line back', () => {
    const shown = { percentage: 0 };
    const { container } = renderOverlay(shown);

    shown.percentage = 33.33;
    act(() => {
      triggerEvent(eventTarget, Events.ANNOTATION_ADDED, { annotation: line() });
    });
    expect(container.textContent).toBe('B-Line/Pleura : 33.33 %');
  });

  it('shows N/A without a fan, and nothing when the setting is off', () => {
    const { container } = renderOverlay({});
    expect(container.textContent).toBe('B-Line/Pleura : N/A');

    act(() => setShowPercentage(false));
    expect(container.textContent).toBe('');
  });
});
