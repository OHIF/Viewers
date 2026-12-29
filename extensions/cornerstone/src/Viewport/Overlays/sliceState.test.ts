import { EVENTS, PlanarViewport, VideoViewport } from '@cornerstonejs/core';
import { displayOrder, observeSlice } from './sliceState';

function scene() {
  const element = document.createElement('div');
  const state = {
    index: 0,
    /** The slice whose image is on display, when a scroll is ahead of it. */
    shown: undefined as number | undefined,
    ids: ['a', 'b', 'c'],
    reversed: false,
    acquisition: true,
    flip: false,
  };
  const shownIndex = () => state.shown ?? state.index;
  const viewport = Object.create(PlanarViewport.prototype);
  Object.defineProperties(viewport, { element: { value: element }, isDestroyed: { value: false } });
  Object.assign(viewport, {
    getImageIds: () => state.ids,
    getSliceIndex: () => state.index,
    getViewReference: () => ({ sliceIndex: shownIndex() }),
    getCurrentImageId: ({ sliceIndex = shownIndex() } = {}) =>
      state.acquisition
        ? state.ids[state.reversed ? state.ids.length - 1 - sliceIndex : sliceIndex]
        : undefined,
    isInAcquisitionPlane: () => state.acquisition,
    getZoom: () => 1,
    getNumberOfSlices: () => (state.acquisition ? state.ids.length : 500),
    canvasToWorld: ([x, y]) => [state.flip ? -x : x, y, 0],
  });
  return { viewport, state, element };
}

it('maps the reversed displayed order without reversing the shared source data', () => {
  const { viewport, state } = scene();
  state.reversed = true;
  const { imageIds, imageIdToIndex } = displayOrder(viewport, 3, 1, 'b');
  expect(imageIds).toEqual(['c', 'b', 'a']);
  expect(imageIdToIndex.get('c')).toBe(0);
  expect(state.ids).toEqual(['a', 'b', 'c']);
});

it('does not mark a reformat, slab, or a stale source frame viewed', () => {
  const { viewport } = scene();
  expect(displayOrder(viewport, 500, 1, undefined).imageIds).toEqual([]);
  expect(displayOrder(viewport, 2, 0, 'a').imageIds).toEqual([]);
  expect(displayOrder(viewport, 3, 1, 'c').imageIds).toEqual([]);
});

it('tracks the live slice, direction, and phase and drops all listeners at unmount', () => {
  const { viewport, element, state } = scene();
  const store = observeSlice(viewport);
  const changed = jest.fn();
  const stop = store.subscribe(changed);
  const first = store.getSnapshot();
  expect(first.imageId).toBe('a');
  state.index = 1;
  element.dispatchEvent(new Event(EVENTS.NEW_IMAGE));
  expect(store.getSnapshot().imageIds).toBe(first.imageIds);
  expect(store.getSnapshot().imageId).toBe('b');
  state.flip = true;
  element.dispatchEvent(new Event(EVENTS.CAMERA_MODIFIED));
  expect(store.getSnapshot().directions.row[0]).toBe(-1);
  state.ids = ['d', 'e', 'f'];
  element.dispatchEvent(new Event(EVENTS.VIEWPORT_DIMENSION_GROUP_CHANGED));
  expect(store.getSnapshot().imageId).toBe('e');
  state.acquisition = false;
  element.dispatchEvent(new Event(EVENTS.NEW_IMAGE));
  expect(store.getSnapshot().numberOfSlices).toBe(500);
  expect(store.getSnapshot().imageIds).toEqual([]);
  stop();
  state.index = 4;
  element.dispatchEvent(new Event(EVENTS.NEW_IMAGE));
  expect(changed).toHaveBeenCalledTimes(4);
});

it('names the slice on display until the image of a scroll arrives', () => {
  const { viewport, element, state } = scene();
  const store = observeSlice(viewport);
  const stop = store.subscribe(jest.fn());
  const { imageIds } = store.getSnapshot();
  expect(imageIds).toEqual(['a', 'b', 'c']);

  state.index = 2;
  state.shown = 0;
  element.dispatchEvent(new Event(EVENTS.CAMERA_MODIFIED));
  expect(store.getSnapshot()).toMatchObject({ sliceIndex: 0, requestedIndex: 2, imageId: 'a' });
  // The loaded and viewed marks of the scrollbar stay while the image loads.
  expect(store.getSnapshot().imageIds).toBe(imageIds);

  state.shown = undefined;
  element.dispatchEvent(new Event(EVENTS.NEW_IMAGE));
  expect(store.getSnapshot()).toMatchObject({ sliceIndex: 2, requestedIndex: 2, imageId: 'c' });
  stop();
});

it('names the video frame on display during a seek and during playback', () => {
  const element = document.createElement('div');
  const ids = Array.from({ length: 16 }, (_, index) => `video/frames/${index + 1}`);
  const state = { requested: 0, shown: 0, playing: false };
  const viewport = Object.create(VideoViewport.prototype);
  Object.defineProperties(viewport, { element: { value: element }, isDestroyed: { value: false } });
  Object.assign(viewport, {
    getZoom: () => 1,
    getImageIds: () => ids,
    getNumberOfSlices: () => ids.length,
    getSliceIndex: () => state.requested,
    getCurrentImageIdIndex: () => state.requested,
    getCurrentImageId: () => ids[state.shown],
    // While it plays, Cornerstone gives the range that plays, from its first frame.
    getViewReference: () => ({ sliceIndex: state.playing ? 0 : state.shown }),
  });
  const store = observeSlice(viewport);
  const stop = store.subscribe(jest.fn());
  const search = jest.spyOn(ids, 'indexOf');

  state.requested = 11;
  element.dispatchEvent(new Event(EVENTS.CAMERA_MODIFIED));
  expect(store.getSnapshot()).toMatchObject({ sliceIndex: 0, requestedIndex: 11, imageId: ids[0] });

  state.shown = 11;
  element.dispatchEvent(new Event(EVENTS.NEW_IMAGE));
  expect(store.getSnapshot()).toMatchObject({ sliceIndex: 11, imageId: ids[11] });

  // Playback names the frame of each event without a search through a long video.
  search.mockClear();
  state.playing = true;
  for (const frame of [4, 5, 6]) {
    Object.assign(state, { requested: frame, shown: frame });
    element.dispatchEvent(new Event(EVENTS.NEW_IMAGE));
    expect(store.getSnapshot()).toMatchObject({ sliceIndex: frame, imageId: ids[frame] });
  }
  expect(search).not.toHaveBeenCalled();
  stop();
});
