import { getEnabledElementByViewportId } from '@cornerstonejs/core';
import getActiveViewportEnabledElement from './getActiveViewportEnabledElement';

jest.mock('@cornerstonejs/core', () => ({
  getEnabledElementByViewportId: jest.fn(),
}));

describe('getActiveViewportEnabledElement', () => {
  const mockViewportGridService = {
    getState: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should return enabled element for active viewport', () => {
    const mockEnabledElement = { viewport: 'test-viewport' };
    mockViewportGridService.getState.mockReturnValue({ activeViewportId: 'viewport-1' });
    (getEnabledElementByViewportId as jest.Mock).mockReturnValue(mockEnabledElement);

    const result = getActiveViewportEnabledElement(mockViewportGridService);

    expect(mockViewportGridService.getState).toHaveBeenCalledTimes(1);
    expect(getEnabledElementByViewportId).toHaveBeenCalledWith('viewport-1');
    expect(result).toBe(mockEnabledElement);
  });

  it('should handle null activeViewportId', () => {
    const mockEnabledElement = null;
    mockViewportGridService.getState.mockReturnValue({ activeViewportId: null });
    (getEnabledElementByViewportId as jest.Mock).mockReturnValue(mockEnabledElement);

    const result = getActiveViewportEnabledElement(mockViewportGridService);

    expect(getEnabledElementByViewportId).toHaveBeenCalledWith(null);
    expect(result).toBe(null);
  });

  it('should handle undefined activeViewportId', () => {
    const mockEnabledElement = undefined;
    mockViewportGridService.getState.mockReturnValue({ activeViewportId: undefined });
    (getEnabledElementByViewportId as jest.Mock).mockReturnValue(mockEnabledElement);

    const result = getActiveViewportEnabledElement(mockViewportGridService);

    expect(getEnabledElementByViewportId).toHaveBeenCalledWith(undefined);
    expect(result).toBe(undefined);
  });

  it('should handle empty state object', () => {
    const mockEnabledElement = undefined;
    mockViewportGridService.getState.mockReturnValue({});
    (getEnabledElementByViewportId as jest.Mock).mockReturnValue(mockEnabledElement);

    const result = getActiveViewportEnabledElement(mockViewportGridService);

    expect(getEnabledElementByViewportId).toHaveBeenCalledWith(undefined);
    expect(result).toBe(undefined);
  });

  it('should handle getEnabledElementByViewportId returning null', () => {
    mockViewportGridService.getState.mockReturnValue({ activeViewportId: 'viewport-1' });
    (getEnabledElementByViewportId as jest.Mock).mockReturnValue(null);

    const result = getActiveViewportEnabledElement(mockViewportGridService);

    expect(result).toBe(null);
  });
});
