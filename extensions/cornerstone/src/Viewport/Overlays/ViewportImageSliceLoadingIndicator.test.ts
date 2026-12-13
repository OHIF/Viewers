import React from 'react';
import { act, render } from '@testing-library/react';
import { Enums, getEnabledElement } from '@cornerstonejs/core';
import ViewportImageSliceLoadingIndicator from './ViewportImageSliceLoadingIndicator';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElement: jest.fn(),
}));

const { ViewportStatus: Status, Events } = Enums;

function mount() {
  const element = document.createElement('div');
  const viewport = {
    type: Enums.ViewportType.PLANAR,
    viewportStatus: Status.RENDERED,
    getCurrentImageIdIndex: () => 4,
  };
  (getEnabledElement as jest.Mock).mockReturnValue({ viewport });
  const view = render(
    React.createElement(ViewportImageSliceLoadingIndicator, {
      element,
      viewportData: { dataShapeType: 'stack' },
    })
  );
  function update(status: Enums.ViewportStatus, event: Enums.Events) {
    viewport.viewportStatus = status;
    act(() => {
      element.dispatchEvent(new CustomEvent(event, { detail: { sliceIndex: 4 } }));
    });
  }
  return { view, update };
}

describe('the slice loading indicator', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('follows the source when a frame fails and the same index is retried', () => {
    const { view, update } = mount();
    update(Status.LOADING, Events.CAMERA_MODIFIED);
    act(() => {
      jest.advanceTimersByTime(55);
    });
    expect(view.queryByText('Loading...')).toBeTruthy();
    update(Status.LOAD_FAILED, Events.IMAGE_RENDERED);
    expect(view.queryByText('Loading...')).toBeNull();
    expect(view.queryByText('Error Loading Image')).toBeTruthy();
    update(Status.NEEDS_RENDER, Events.NEW_IMAGE);
    expect(view.container.textContent).toBe('');
  });

  it('cancels a pending indicator on a quick return and on unmount', () => {
    const { view, update } = mount();
    update(Status.LOADING, Events.CAMERA_MODIFIED);
    update(Status.RENDERED, Events.NEW_IMAGE);
    act(() => {
      jest.advanceTimersByTime(55);
    });
    expect(view.container.textContent).toBe('');
    const initial = jest.getTimerCount();
    update(Status.LOADING, Events.CAMERA_MODIFIED);
    expect(jest.getTimerCount()).toBe(initial + 1);
    view.unmount();
    expect(jest.getTimerCount()).toBe(initial);
  });
});
