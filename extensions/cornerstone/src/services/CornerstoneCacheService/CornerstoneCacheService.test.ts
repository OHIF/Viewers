import { Enums } from '@cornerstonejs/core';
import CornerstoneCacheService from './CornerstoneCacheService';
import getCornerstoneViewportType from '../../utils/getCornerstoneViewportType';

jest.mock('../../utils/getCornerstoneViewportType', () => ({
  __esModule: true,
  default: jest.fn(),
}));

describe('CornerstoneCacheService', () => {
  let service: CornerstoneCacheService;

  const createDisplaySet = (isOverlayDisplaySet = false) =>
    ({
      isReconstructable: true,
      isOverlayDisplaySet,
    }) as any;

  beforeEach(() => {
    jest.clearAllMocks();

    service = new CornerstoneCacheService({} as any);

    (getCornerstoneViewportType as jest.Mock).mockImplementation(
      (_viewportType, _displaySets, useNextViewports) =>
        useNextViewports === false ? Enums.ViewportType.STACK : Enums.ViewportType.PLANAR_NEXT
    );

    jest.spyOn(service as any, '_getVolumeViewportData').mockResolvedValue({});

    jest.spyOn(service as any, '_getStackViewportData').mockResolvedValue({});

    jest.spyOn(service as any, '_getOtherViewportData').mockResolvedValue({});
  });

  it('converts multiple reconstructable image display sets into a volume', async () => {
    const displaySets = [createDisplaySet(), createDisplaySet()];

    const result = await service.createViewportData(
      displaySets,
      { viewportType: 'stack' } as any,
      null
    );

    expect(result.dataShapeType).toBe(Enums.ViewportType.ORTHOGRAPHIC);
  });

  it('keeps a stack viewport when a SEG overlay is added', async () => {
    const displaySets = [createDisplaySet(), createDisplaySet(true)];

    const result = await service.createViewportData(
      displaySets,
      { viewportType: 'stack' } as any,
      null
    );

    expect(result.dataShapeType).toBe(Enums.ViewportType.STACK);
  });

  it('keeps a stack viewport when an RTSTRUCT overlay is added', async () => {
    const displaySets = [createDisplaySet(), createDisplaySet(true)];

    const result = await service.createViewportData(
      displaySets,
      { viewportType: 'stack' } as any,
      null
    );

    expect(result.dataShapeType).toBe(Enums.ViewportType.STACK);
  });

  it('keeps volume fusion when multiple image display sets include an overlay', async () => {
    const displaySets = [createDisplaySet(), createDisplaySet(), createDisplaySet(true)];

    const result = await service.createViewportData(
      displaySets,
      { viewportType: 'stack' } as any,
      null
    );

    expect(result.dataShapeType).toBe(Enums.ViewportType.ORTHOGRAPHIC);
  });
});
