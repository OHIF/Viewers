import React from 'react';
import { render } from '@testing-library/react';

import { dynamicSource } from '../../initCineService';
import CinePlayer from './CinePlayer';

let mockPlayer: { updateDynamicInfo: (info: { dimensionGroupNumber: number }) => void };
jest.mock('@ohif/ui-next', () => ({
  CinePlayer: props => {
    mockPlayer = props;
    return null;
  },
  useCine: () => [
    { isCineEnabled: true, cines: {} },
    {
      isViewportCineClosed: () => false,
      setIsCineEnabled: () => undefined,
      releaseViewport: () => undefined,
    },
  ],
  useViewportGrid: () => [{ activeViewportId: 'a' }],
}));
jest.mock('@ohif/core', () => ({ useCustomization: () => undefined }));
jest.mock('@state', () => ({ useAppConfig: () => [{}] }), { virtual: true });
jest.mock('../../initCineService', () => ({ dynamicSource: jest.fn(), videoFrameRate: jest.fn() }));
const mockViewport = { isDestroyed: false, setViewState: jest.fn(), render: jest.fn() };
jest.mock('../../hooks/useViewportDisplaySets', () => ({
  useViewportDisplaySets: () => ({
    viewport: mockViewport,
    backgroundDisplaySet: { displaySetInstanceUID: 'pet' },
  }),
}));

describe('the dimension group slider, drawn while the pane followed the series', () => {
  const volume = { dimensionGroupNumber: 2, numDimensionGroups: 4 };
  const source = (independent: boolean, of = volume) =>
    jest
      .mocked(dynamicSource)
      .mockReturnValue({ viewport: mockViewport, volume: of, independent, group: 2 } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    volume.dimensionGroupNumber = 2;
    mockViewport.isDestroyed = false;
    source(false);
    render(
      <CinePlayer
        enabledVPElement={document.createElement('div')}
        viewportId="a"
        servicesManager={{} as never}
      />
    );
  });
  const move = () => mockPlayer.updateDynamicInfo({ dimensionGroupNumber: 3 });

  it('moves the series', () => {
    move();
    expect(volume.dimensionGroupNumber).toBe(3);
    expect(mockViewport.setViewState).not.toHaveBeenCalled();
  });

  it('moves only the pane once that is pinned, though nothing drew the slider again', () => {
    source(true);
    move();
    expect(mockViewport.setViewState).toHaveBeenCalledWith({ dimensionGroupNumber: 3 });
    expect(volume.dimensionGroupNumber).toBe(2);
  });

  it.each([
    ['shows another series', () => source(false, { ...volume })],
    ['is gone', () => (mockViewport.isDestroyed = true)],
  ])('moves nothing once the pane %s', (_, change) => {
    change();
    const now = dynamicSource(mockViewport as never).volume;
    move();
    expect([volume.dimensionGroupNumber, now.dimensionGroupNumber]).toEqual([2, 2]);
    expect(mockViewport.setViewState).not.toHaveBeenCalled();
  });
});
