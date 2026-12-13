import React from 'react';
import { act, render } from '@testing-library/react';
import { Enums, eventTarget, cache } from '@cornerstonejs/core';
import CinePlayer from './CinePlayer';

const mockCineService = {
  getState: jest.fn(() => ({ cines: mockCines })),
  setCine: jest.fn(),
  setIsCineEnabled: jest.fn(),
  playClip: jest.fn(),
  stopClip: jest.fn(),
  setViewportCineClosed: jest.fn(),
};
const mockCines = { 'viewport-1': { isPlaying: true, frameRate: 10 } };

let mockPlayer: React.ComponentType = () => null;
jest.mock('@ohif/core', () => ({ useCustomization: () => mockPlayer }));

jest.mock('@ohif/ui-next', () => ({
  useCine: () => [{ isCineEnabled: true, cines: mockCines }, mockCineService],
}));

jest.mock('@state', () => ({ useAppConfig: () => [{}] }), { virtual: true });

function renderCinePlayer(element: HTMLDivElement, overrides: Record<string, unknown> = {}) {
  const servicesManager = {
    services: {
      cineService: mockCineService,
      displaySetService: {
        getDisplaySetByUID: () => ({ displaySetInstanceUID: 'ct' }),
      },
      viewportGridService: {
        getState: () => ({
          viewports: new Map([['viewport-1', { displaySetInstanceUIDs: ['ct'] }]]),
        }),
      },
      ...overrides,
    },
  };

  return render(
    React.createElement(CinePlayer, {
      enabledVPElement: element,
      viewportId: 'viewport-1',
      servicesManager,
    } as never)
  );
}

function fireDisplaySetsChanged(element: HTMLDivElement, sourceChanged: boolean) {
  act(() => {
    element.dispatchEvent(
      new CustomEvent(Enums.Events.DISPLAY_SETS_CHANGED, {
        detail: {
          viewportId: 'viewport-1',
          displaySets: [
            { displaySetId: 'ct', role: 'source' },
            { displaySetId: 'labelmap', role: 'overlay' },
          ],
          sourceDisplaySetId: 'ct',
          added: sourceChanged ? ['ct'] : ['labelmap'],
          removed: [],
          sourceChanged,
        },
      })
    );
  });
}

describe('the cine player and the display sets of its viewport', () => {
  beforeEach(() => {
    mockPlayer = () => null;
    Object.values(mockCineService).forEach(fn => fn.mockClear());
  });

  it('listens once to DISPLAY_SETS_CHANGED and lets go of the same listener', () => {
    const element = document.createElement('div');
    const add = jest.spyOn(element, 'addEventListener');
    const remove = jest.spyOn(element, 'removeEventListener');

    const { unmount } = renderCinePlayer(element);
    const added = add.mock.calls.filter(([name]) => name === Enums.Events.DISPLAY_SETS_CHANGED);

    expect(added).toHaveLength(1);

    unmount();
    const removed = remove.mock.calls.filter(
      ([name]) => name === Enums.Events.DISPLAY_SETS_CHANGED
    );

    expect(removed).toHaveLength(1);
    expect(removed[0][1]).toBe(added[0][1]);
  });

  it('reflects only this pane and does not reset a shared phase on mount', () => {
    const element = document.createElement('div');
    let props;
    mockPlayer = next => {
      props = next;
      return null;
    };
    const volume = {
      volumeId: 'stream:pet',
      isDynamicVolume: () => true,
      numDimensionGroups: 20,
      dimensionGroupNumber: 5,
    };
    const viewport = {
      id: 'viewport-1',
      element,
      getViewState: () => ({ dimensionGroupNumber: 10 }),
    };
    const select = jest.fn();
    const spy = jest.spyOn(cache, 'getVolume').mockReturnValue(volume as never);
    try {
      renderCinePlayer(element, {
        cornerstoneViewportService: {
          getCornerstoneViewport: () => viewport,
          getDynamicVolume: () => volume,
          setDimensionGroupNumber: select,
        },
        displaySetService: {
          getDisplaySetByUID: () => ({
            isDynamicVolume: true,
            displaySetInstanceUID: 'pet',
            dynamicVolumeInfo: { dimensionGroups: Array(20), splittingTag: 'phase' },
          }),
        },
      });
      expect(volume.dimensionGroupNumber).toBe(5);
      expect(props.dynamicInfo).toMatchObject({ dimensionGroupNumber: 10, label: 'phase' });
      act(() =>
        eventTarget.dispatchEvent(
          new CustomEvent(Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED, {
            detail: { volumeId: volume.volumeId, dimensionGroupNumber: 20 },
          })
        )
      );
      expect(props.dynamicInfo.dimensionGroupNumber).toBe(10);
      act(() =>
        element.dispatchEvent(
          new CustomEvent(Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED, {
            detail: { volumeId: volume.volumeId, dimensionGroupNumber: 11, numDimensionGroups: 20 },
          })
        )
      );
      expect(props.dynamicInfo).toMatchObject({ dimensionGroupNumber: 11, label: 'phase' });
      props.updateDynamicInfo({ ...props.dynamicInfo, dimensionGroupNumber: 12 });
      expect(select).toHaveBeenCalledWith('viewport-1', 12);
      expect(volume.dimensionGroupNumber).toBe(5);
    } finally {
      spy.mockRestore();
    }
  });

  it('leaves the cine alone when a labelmap is added', () => {
    const element = document.createElement('div');
    renderCinePlayer(element);
    mockCineService.setCine.mockClear();

    fireDisplaySetsChanged(element, false);

    expect(mockCineService.setCine).not.toHaveBeenCalled();
  });

  it('does not stop a cine that another listener of the same event started', () => {
    const element = document.createElement('div');
    renderCinePlayer(element);
    mockCineService.setCine.mockClear();
    mockCines['viewport-1'].isPlaying = false;

    fireDisplaySetsChanged(element, true);
    mockCines['viewport-1'].isPlaying = true;

    expect(mockCineService.setCine).toHaveBeenCalledTimes(1);
    expect(mockCineService.setCine.mock.calls[0][0].isPlaying).toBeUndefined();
  });

  it('takes the frame rate of the series again when the source changes, and keeps playing', () => {
    const element = document.createElement('div');
    renderCinePlayer(element);
    mockCineService.setCine.mockClear();

    fireDisplaySetsChanged(element, true);

    expect(mockCineService.setCine).toHaveBeenCalledTimes(1);
    expect(mockCineService.setCine).toHaveBeenCalledWith({
      id: 'viewport-1',
      isPlaying: true,
      frameRate: 24,
    });
  });
});
