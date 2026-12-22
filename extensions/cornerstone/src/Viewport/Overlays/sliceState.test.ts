import { EVENTS, PlanarViewport } from '@cornerstonejs/core';
import { displayOrder, observeSlice } from './sliceState';

function scene() {
  const element = document.createElement('div');
  const state = { index: 0, ids: ['a', 'b', 'c'], reversed: false, acquisition: true, flip: false };
  const viewport = Object.create(PlanarViewport.prototype);
  Object.defineProperties(viewport, { element: { value: element }, isDestroyed: { value: false } });
  Object.assign(viewport, {
    getImageIds: () => state.ids,
    getSliceIndex: () => state.index,
    getCurrentImageId: ({ sliceIndex = state.index } = {}) =>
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
