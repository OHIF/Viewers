import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { Enums, eventTarget, triggerEvent } from '@cornerstonejs/core';

import ViewportWindowLevel from './ViewportWindowLevel';
import { getHistogram } from './getViewportVolumeHistogram';

/** The histogram of a pane follows the load of its volume, against Cornerstone's own events. */
jest.mock('./getViewportVolumeHistogram', () => ({ getHistogram: jest.fn() }));
// No JSX here: the React Compiler would import its runtime outside of the factory.
jest.mock('@ohif/ui-next', () => {
  const { createElement } = jest.requireActual('react');
  const section = ({ children }) => createElement('div', null, children);
  return {
    PanelSection: Object.assign(section, { Header: 'h3', Content: 'div' }),
    WindowLevel: ({ histogram }) =>
      createElement('div', { 'data-testid': 'histogram' }, histogram.name),
  };
});
const mockLayerSource: { volume?: unknown } = {};
jest.mock('../../hooks/useViewportDisplaySets', () => ({
  useViewportDisplaySets: () => ({
    viewportDisplaySets: [{ displaySetInstanceUID: 'ct', Modality: 'CT' }],
  }),
}));
jest.mock('../../hooks/useViewportRendering', () => ({
  useViewportRendering: () => ({ layerSource: mockLayerSource, windowLevel: {} }),
}));

const {
  IMAGE_CACHE_IMAGE_REMOVED,
  IMAGE_VOLUME_LOADING_COMPLETED,
  IMAGE_VOLUME_LOADING_CANCELLED,
} = Enums.Events;
const loadStatus = { loaded: false, loading: true, cancelled: false };
let loaded: number;
const volume = {
  volumeId: 'volume',
  imageIds: ['a', 'b'],
  loadStatus,
  getImageQuality: (index: number) =>
    index < loaded ? Enums.ImageQualityStatus.FULL_RESOLUTION : undefined,
  voxelManager: { numberOfComponents: 1, getCompleteScalarDataArray: () => [1, 2] },
};
mockLayerSource.volume = volume;
const answers: Array<(histogram: unknown) => void> = [];

/** A load ends, or stops, with some of the two images in; the pane reads it a moment later. */
const loadEnds = async (images: number, event: string = IMAGE_VOLUME_LOADING_COMPLETED) => {
  loaded = images;
  Object.assign(loadStatus, { loading: false, loaded: images === 2 });
  await act(async () => {
    triggerEvent(eventTarget, event, { volumeId: 'volume' });
    jest.advanceTimersByTime(100);
  });
};
/** An image leaves the cache after the load. Cornerstone still says that the volume is loaded. */
const imageLeaves = (imageId: string) => {
  loaded = volume.imageIds.includes(imageId) ? 1 : loaded;
  act(() => {
    triggerEvent(eventTarget, IMAGE_CACHE_IMAGE_REMOVED, { imageId });
  });
};
const wait = () => act(async () => void jest.advanceTimersByTime(100));
const answer = (index: number, name: string) => act(async () => answers[index]({ name }));
const shown = () => screen.queryByTestId('histogram')?.textContent;

beforeEach(async () => {
  jest.useFakeTimers();
  loaded = 0;
  answers.length = 0;
  Object.assign(loadStatus, { loaded: false, loading: true, cancelled: false });
  (getHistogram as jest.Mock).mockImplementation(
    () => new Promise(resolve => answers.push(resolve))
  );
  render(<ViewportWindowLevel viewportId="vp" />);
  await act(async () => void jest.advanceTimersByTime(100));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('waits for every image, also after a load that ended without one, and shows after a good retry', async () => {
  await loadEnds(1);
  expect(getHistogram).not.toHaveBeenCalled();
  expect(shown()).toBeUndefined();

  await loadEnds(2);
  await answer(0, 'complete');
  expect(shown()).toBe('complete');
});

it('takes the histogram away when images of the volume are gone and its load stops', async () => {
  await loadEnds(2);
  await answer(0, 'complete');
  Object.assign(loadStatus, { cancelled: true });
  await loadEnds(1, IMAGE_VOLUME_LOADING_CANCELLED);
  expect(shown()).toBeUndefined();
});

it.each([IMAGE_VOLUME_LOADING_COMPLETED, IMAGE_VOLUME_LOADING_CANCELLED])(
  'drops an answer that comes after the data changed, and before the next look at it (%s)',
  async event => {
    await loadEnds(2);
    // Images are gone, and the load ends or stops without them.
    loaded = 1;
    Object.assign(loadStatus, {
      loaded: false,
      cancelled: event === IMAGE_VOLUME_LOADING_CANCELLED,
    });
    act(() => {
      triggerEvent(eventTarget, event, { volumeId: 'volume' });
    });
    await answer(0, 'stale');
    expect(shown()).toBeUndefined();
    await act(async () => void jest.advanceTimersByTime(100));
    expect(shown()).toBeUndefined();
  }
);

it('goes with an image that leaves the cache after the load, and comes back with a retry', async () => {
  await loadEnds(2);
  await answer(0, 'complete');
  imageLeaves('of another series');
  await wait();
  // Not counted again.
  expect(answers).toHaveLength(1);
  expect(shown()).toBe('complete');

  imageLeaves('b');
  await wait();
  expect(shown()).toBeUndefined();

  await loadEnds(2);
  await answer(1, 'retried');
  expect(shown()).toBe('retried');
});

it('drops an answer under way when an image leaves the cache', async () => {
  await loadEnds(2);
  imageLeaves('b');
  await answer(0, 'stale');
  expect(shown()).toBeUndefined();
  await wait();
  expect(shown()).toBeUndefined();
});

it('shows no histogram that was asked for before a newer look at the data', async () => {
  await loadEnds(2);
  await loadEnds(1);
  await answer(0, 'stale');
  expect(shown()).toBeUndefined();

  await loadEnds(2);
  await loadEnds(2);
  await answer(2, 'newest');
  await answer(1, 'older');
  expect(shown()).toBe('newest');
});
