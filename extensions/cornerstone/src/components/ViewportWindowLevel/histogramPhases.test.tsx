import React from 'react';
import { act, render, screen } from '@testing-library/react';
import {
  cache,
  EVENTS,
  eventTarget,
  PlanarViewport,
  StreamingDynamicImageVolume,
  triggerEvent,
} from '@cornerstonejs/core';

import ViewportWindowLevel from './ViewportWindowLevel';
import { calculateHistogram } from './histogram';

/**
 * The histogram follows what the pane shows, through the real hook and its store, with the React
 * Compiler as in the application. The viewport is the same object all the time: only Cornerstone's
 * events say that it shows something else.
 */
jest.mock('./getViewportVolumeHistogram', () => ({
  getHistogram: async data => jest.requireActual('./histogram').calculateHistogram({ data }),
}));
// No JSX here: the React Compiler would import its runtime outside of the factory.
jest.mock('@ohif/ui-next', () => {
  const { createElement } = jest.requireActual('react');
  const section = ({ children }) => createElement('div', null, children);
  return {
    PanelSection: Object.assign(section, { Header: 'h3', Content: 'div' }),
    WindowLevel: ({ histogram }) =>
      createElement('div', { 'data-testid': 'histogram' }, histogram.bins.join()),
  };
});

const mockLayer = { displaySetInstanceUID: 'pt', Modality: 'MR' };
jest.mock('../../hooks/useViewportDisplaySets', () => ({
  useViewportDisplaySets: () => ({ viewportDisplaySets: [mockLayer], foregroundDisplaySets: [] }),
}));
const mockSubscribe = () => ({ unsubscribe: () => undefined });
let mockViewport: unknown;
const mockSystem = {
  commandsManager: {},
  servicesManager: {
    services: {
      customizationService: { getCustomization: () => undefined },
      colorbarService: { EVENTS: {}, subscribe: mockSubscribe, hasColorbar: () => false },
      cornerstoneViewportService: {
        EVENTS: {},
        subscribe: mockSubscribe,
        getCornerstoneViewport: () => mockViewport,
      },
    },
  },
};
jest.mock('@ohif/core', () => ({
  // From its own file: the index loads every service of the platform.
  ButtonLocation: jest.requireActual(
    '../../../../../platform/core/src/services/ToolBarService/ToolbarService'
  ).ButtonLocation,
  useSystem: () => mockSystem,
}));

/** The same lowest and highest value in each: only the bins tell them apart. */
const values = { 1: [0, 1, 1, 10], 2: [0, 9, 9, 10], 3: [0, 5, 5, 10] };
const binsOf = (key: number) => calculateHistogram({ data: values[key] }).bins.join();
const shown = () => screen.queryByTestId('histogram')?.textContent;
const read = () => act(async () => void jest.advanceTimersByTime(100));

function makeViewport(own: Record<string, unknown>) {
  const viewport = {
    element: document.createElement('div'),
    defaultOptions: {},
    getDisplaySets: () => [],
    getRenderPlan: () => [],
    getScalarRange: () => [0, 10],
    getVOILUTState: () => undefined,
    getEffectiveDisplaySetAppearance: () => ({ voiRange: { lower: 0, upper: 5 } }),
    ...own,
  };
  mockViewport = Object.setPrototypeOf(viewport, PlanarViewport.prototype);
  return viewport;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('follows the dimension group on display, and shows none for a group that is not in', async () => {
  const loaded = new Set([1, 2]);
  const count = jest.fn((group: number) => values[group]);
  const volume = Object.setPrototypeOf(
    {
      volumeId: 'pet',
      dimensionGroupNumber: 1,
      dimensions: [2, 2, 1],
      isDynamicVolume: () => true,
      isDimensionGroupLoaded: (group: number) => loaded.has(group),
      getDimensionGroupSliceImageIds: (group: number) => [`image:${group}`],
      getDimensionGroupImageIds: (group: number) => [`image:${group}`],
      voxelManager: {
        numberOfComponents: 1,
        getDimensionGroupScalarData: count,
      },
    },
    StreamingDynamicImageVolume.prototype
  );
  jest.spyOn(cache, 'getVolume').mockReturnValue(volume);
  // A fusion pane: the 4D series is a layer over the CT, and the pane follows the volume.
  const { element } = makeViewport({
    getDisplaySets: () => [
      { displaySetId: 'ct', options: { volumeId: 'ct' } },
      { displaySetId: 'pt', options: { volumeId: 'pet' } },
    ],
    getDisplaySetIdForVolumeId: (id: string) => (id === 'pet' ? 'pt' : 'ct'),
    getSourceDisplaySetId: () => 'ct',
    getViewState: () => ({}),
  });
  const show = (group: number) =>
    act(() => {
      volume.dimensionGroupNumber = group;
      triggerEvent(element, EVENTS.VIEWPORT_DIMENSION_GROUP_CHANGED, { viewportId: 'pane' });
    });

  render(<ViewportWindowLevel viewportId="pane" />);
  await read();
  expect(shown()).toBe(binsOf(1));

  show(2);
  // Not that of the group before, until the new one is counted.
  expect(shown()).toBeUndefined();
  await read();
  expect(shown()).toBe(binsOf(2));

  show(3);
  await read();
  expect(shown()).toBeUndefined();

  // A retry brings the group.
  loaded.add(3);
  act(() => {
    triggerEvent(eventTarget, EVENTS.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED, { volumeId: 'pet' });
  });
  await read();
  expect(shown()).toBe(binsOf(3));

  show(1);
  await read();
  expect(shown()).toBe(binsOf(1));

  // Images leave the cache: only one of the group on display matters, and nothing is counted again.
  const lose = async (group: number) => {
    loaded.delete(group);
    act(() => {
      triggerEvent(eventTarget, EVENTS.IMAGE_CACHE_IMAGE_REMOVED, { imageId: `image:${group}` });
    });
    await read();
  };
  count.mockClear();
  await lose(2);
  expect(shown()).toBe(binsOf(1));
  await lose(1);
  expect(shown()).toBeUndefined();
  expect(count).not.toHaveBeenCalled();
});

it('follows the image on display of a stack', async () => {
  let current = 1;
  jest
    .spyOn(cache, 'getImage')
    .mockImplementation(imageId => ({ getPixelData: () => values[Number(imageId)] }) as never);
  const { element } = makeViewport({
    getDisplaySets: () => [{ displaySetId: 'pt', options: {} }],
    getSourceDisplaySetId: () => 'pt',
    getCurrentImageId: () => String(current),
  });
  render(<ViewportWindowLevel viewportId="pane" />);
  await read();
  expect(shown()).toBe(binsOf(1));

  current = 2;
  act(() => {
    triggerEvent(element, EVENTS.NEW_IMAGE, { viewportId: 'pane' });
  });
  await read();
  expect(shown()).toBe(binsOf(2));
});
