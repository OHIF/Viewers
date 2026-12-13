import { useLayoutEffect } from 'react';
import { act, renderHook } from '@testing-library/react';
import { Enums as CoreEnums } from '@cornerstonejs/core';
import { Enums } from '@cornerstonejs/tools';
import { useViewportSegmentations } from './useViewportSegmentations';

const mockServices: Record<string, unknown> = {};
jest.mock('@ohif/core', () => ({
  useSystem: () => ({ servicesManager: { services: mockServices } }),
}));

function setup() {
  const mask = { segmentationId: 'a', segments: { 1: { label: 'First' } } };
  const rows = jest.fn((viewportId: string) => [
    { viewportId, segmentationId: 'a', visible: true },
  ]);
  const stop = jest.fn();
  const subscribe = jest.fn(() => ({ unsubscribe: jest.fn() }));
  let change: (event?: Event) => void;
  const viewport = {
    id: 'left',
    type: 'planar',
    getViewState: () => ({ dimensionGroupNumber: 10 }),
  };
  const ids = jest.fn(() => ['ct']);
  const grids = new Map();
  Object.assign(mockServices, {
    cornerstoneViewportService: { getCornerstoneViewport: () => viewport },
    displaySetService: { getDisplaySetByUID: () => ({ Modality: 'CT' }) },
    customizationService: { getCustomization: () => ({}) },
    viewportGridService: {
      getDisplaySetsUIDsForViewport: ids,
      EVENTS: { GRID_STATE_CHANGED: 'grid', ACTIVE_VIEWPORT_ID_CHANGED: 'active' },
      subscribe: (type, refresh) => {
        grids.set(type, refresh);
        return { unsubscribe: () => grids.delete(type) };
      },
    },
    segmentationService: {
      EVENTS: {},
      subscribe,
      subscribeToViewport: (id, callback) => {
        change = callback;
        return stop;
      },
      getPanelSegmentations: rows,
      getSegmentations: () => [mask],
      getSegmentation: () => mask,
    },
  });
  return {
    rows,
    ids,
    grids,
    stop,
    subscribe,
    emit: (name: string) => act(() => change(new Event(name))),
  };
}

it('reads the current rows once per display change and skips pixel and camera updates by default', () => {
  const { rows, subscribe, stop, emit } = setup();
  const { result, unmount } = renderHook(() => useViewportSegmentations({ viewportId: 'left' }));
  expect(result.current.segmentationsWithRepresentations).toHaveLength(1);
  expect(rows).toHaveBeenCalledTimes(1);
  emit(Enums.Events.SEGMENTATION_DATA_MODIFIED);
  emit(CoreEnums.Events.CAMERA_MODIFIED);
  expect(rows).toHaveBeenCalledTimes(1);
  emit(Enums.Events.SEGMENTATION_MODIFIED);
  expect(rows).toHaveBeenCalledTimes(2);
  emit(CoreEnums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED);
  expect(rows).toHaveBeenCalledTimes(3);
  expect(subscribe).not.toHaveBeenCalled();
  unmount();
  expect(stop).toHaveBeenCalledTimes(1);
});

it('can opt into pixel changes and forgets rows as soon as the pane is empty', () => {
  const { rows, ids, grids, emit } = setup();
  const { result, unmount } = renderHook(() =>
    useViewportSegmentations({ viewportId: 'left', subscribeToDataModified: true })
  );
  emit(Enums.Events.SEGMENTATION_DATA_MODIFIED);
  expect(rows).toHaveBeenCalledTimes(2);
  ids.mockReturnValue([]);
  act(() => {
    grids.get('grid')();
  });
  expect(result.current.segmentationsWithRepresentations).toEqual([]);
  unmount();
  expect(grids.size).toBe(0);
});

it('never exposes the previous reader in the first render of a new pane', () => {
  setup();
  const seen: string[] = [];
  const { rerender, unmount } = renderHook(
    ({ viewportId }) => {
      const rows = useViewportSegmentations({ viewportId }).segmentationsWithRepresentations;
      useLayoutEffect(() => {
        for (const { representation } of rows)
          seen.push(viewportId + '=' + representation.viewportId);
      }, [rows, viewportId]);
    },
    { initialProps: { viewportId: 'left' } }
  );
  rerender({ viewportId: 'right' });
  expect(seen).toContain('left=left');
  expect(seen).toContain('right=right');
  expect(seen).not.toContain('right=left');
  unmount();
});
