import getSopClassHandlerModule, { loadMap } from './getSopClassHandlerModule';

const mockVolumes = new Map();
const mockDecode = jest.fn();
const mockFetch = jest.fn();
const mockWrite = jest.fn();
const mockCreate = jest.fn((sourceId, { volumeId }) => {
  const volume = {
    metadata: {},
    volumeId,
    voxelManager: { setCompleteScalarDataArray: mockWrite },
  };
  mockVolumes.set(volumeId, volume);
  return volume;
});
jest.mock('@ohif/core', () => ({
  utils: { getLatestInstanceDateTime: () => ({}), guid: () => 'id' },
}));
jest.mock('@ohif/extension-cornerstone', () => ({
  VOLUME_LOADER_SCHEME: 'derived',
  dicomLoaderService: { findDicomDataPromise: (...args) => mockFetch(...args) },
}));
jest.mock('@cornerstonejs/core', () => ({
  metaData: {},
  cache: { getVolume: id => mockVolumes.get(id) },
  volumeLoader: {
    createAndCacheDerivedVolume: (sourceId, options) => mockCreate(sourceId, options),
  },
  utilities: { windowLevel: { toWindowLevel: (min, max) => [min, max] } },
}));
jest.mock('@cornerstonejs/adapters', () => ({
  adaptersPMAP: {
    Cornerstone3D: { ParametricMap: { generateToolState: (...args) => mockDecode(...args) } },
  },
}));

describe('loading parametric maps', () => {
  const publish = jest.fn();
  const servicesManager = {
    services: {
      segmentationService: {
        EVENTS: { SEGMENTATION_LOADING_COMPLETE: 'loaded' },
        _broadcastEvent: publish,
      },
    },
  } as unknown as AppTypes.ServicesManager;
  it('resolves the referenced instance across a split series and refuses ambiguity', () => {
    const references = {
      SeriesInstanceUID: 'series',
      ReferencedInstanceSequence: { ReferencedSOPInstanceUID: 'sop-b' },
    };
    const a = { displaySetInstanceUID: 'a' },
      b = { displaySetInstanceUID: 'b' };
    const getDisplaySetsForReferences = jest.fn().mockReturnValue([b]);
    const services = {
      displaySetService: { getDisplaySetsForReferences, getDisplaySetsForSeries: () => [a, b] },
    };
    const [handler] = getSopClassHandlerModule({ servicesManager: { services } } as never);
    const [read] = handler.getDisplaySetsFromSeries([
      { ReferencedSeriesSequence: references, SeriesDescription: 'Map' },
    ]);
    expect(read.getReferenceDisplaySet()).toBe(b);
    expect(read.getReferencedVolumeId()).toBe('derived:b');
    expect(getDisplaySetsForReferences).toHaveBeenCalledWith([
      {
        SeriesInstanceUID: 'series',
        ReferencedInstanceSequence: [references.ReferencedInstanceSequence],
      },
    ]);
    getDisplaySetsForReferences.mockReturnValueOnce([a, b]);
    expect(read.getReferenceDisplaySet()).toBeUndefined();
  });

  const source = { imageIds: ['a', 'b'] };
  const map = { displaySetInstanceUID: 'map', instance: {}, getReferencedVolumeId: () => 'ct' };
  const load = () => loadMap(map, servicesManager, {});
  beforeEach(() => {
    jest.clearAllMocks();
    mockVolumes.clear();
    mockVolumes.set('ct', source);
    mockFetch.mockResolvedValue(new ArrayBuffer(0));
    mockDecode.mockResolvedValue({ pixelData: new Uint16Array([1, 65432]) });
  });
  it('mounts the first read, a second waiting pane and a cached reopen under one ID', async () => {
    const [a, b] = await Promise.all([load(), load()]);
    expect(a).toBe(b);
    expect(await load()).toBe(a);
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(a.volumeId).toBe('derived:map');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(mockWrite).toHaveBeenCalledWith(new Float32Array([100, 6543200]));
    expect(a.metadata.voiLut).toEqual([[100, 6543200]]);
  });
  it('never publishes into a volume that replaced the source while awaiting pixels', async () => {
    mockDecode.mockImplementationOnce(async () => {
      mockVolumes.set('ct', { ...source });
      return { pixelData: new Float32Array([0, 1]) };
    });
    await expect(load()).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockWrite).not.toHaveBeenCalled();
    expect(mockVolumes.has('derived:map')).toBe(false);
  });
  it('reports read failure once and permits an immediate retry', async () => {
    mockFetch.mockRejectedValueOnce(new Error('test network failure'));
    await expect(load()).rejects.toThrow('test network failure');
    expect(publish).toHaveBeenCalledTimes(1);
    await expect(load()).resolves.toHaveProperty('volumeId', 'derived:map');
  });
});
