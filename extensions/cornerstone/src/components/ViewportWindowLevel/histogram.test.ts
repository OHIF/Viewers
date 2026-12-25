import { Enums, PlanarViewport, StreamingDynamicImageVolume, cache } from '@cornerstonejs/core';
import { calculateHistogram } from './histogram';
import { getLayerSource } from '../../hooks/viewportLayerStore';
import { readScalarData } from './utils';

afterEach(() => jest.restoreAllMocks());

it('counts both endpoints and ignores nonfinite values and padding', () => {
  const data = new Float32Array([-Infinity, -1000, -10, 0, 1, 1, NaN, Infinity]);
  const histogram = calculateHistogram({ data, min: -999 });
  expect(histogram.range).toEqual({ min: -10, max: 1 });
  expect(histogram.bins[0]).toBe(1);
  expect(histogram.maxBin).toBe(255);
  expect(histogram.maxBinValue).toBe(2);
  expect(histogram.bins.reduce((a, b) => a + b)).toBe(4);
});

it('ignores empty or uniform images', () => {
  expect(calculateHistogram({ data: [0, 0] })).toBeUndefined();
  expect(calculateHistogram({ data: [NaN, -1000], min: -999 })).toBeUndefined();
});

it('reads the pane phase once it is ready without moving another pane', () => {
  const read = jest.fn(group => [group, 10]);
  const volume = Object.create(StreamingDynamicImageVolume.prototype, {
    dimensionGroupNumber: { value: 2 },
    voxelManager: { value: { numberOfComponents: 1, getDimensionGroupScalarData: read } },
    isDimensionGroupLoaded: { value: (group: number) => group === 1 },
    isDynamicVolume: { value: () => true },
    dimensions: { value: [1, 1, 2] },
    getDimensionGroupSliceImageIds: { value: () => ['a', 'b'] },
  });
  jest.spyOn(cache, 'getVolume').mockReturnValue(volume);
  const viewport = Object.assign(Object.create(PlanarViewport.prototype), {
    getDisplaySets: () => [
      { displaySetId: 'ct', options: { volumeId: 'v1' } },
      { displaySetId: 'pt', options: { volumeId: 'v2' } },
    ],
    getViewState: () => ({ dimensionGroupNumber: 1 }),
    getSourceDisplaySetId: () => 'ct',
  });
  const source = getLayerSource(viewport, 'pt');
  expect(cache.getVolume).toHaveBeenCalledWith('v2');
  expect(readScalarData(source.volume, source.group)).toEqual([1, 10]);
  expect(readScalarData(volume, 2)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  expect(volume.dimensionGroupNumber).toEqual(2);
  expect(getLayerSource(viewport, 'other')).toBeUndefined();
});

it('reads no phase that has no image of a slice, where the voxels are zeros', () => {
  const read = jest.fn();
  // The loader leaves a hole in the list for the missing slice.
  const slices = new Array<string>(3);
  slices[0] = 'a';
  slices[2] = 'c';
  const volume = Object.create(StreamingDynamicImageVolume.prototype, {
    voxelManager: { value: { numberOfComponents: 1, getDimensionGroupScalarData: read } },
    isDimensionGroupLoaded: { value: () => true },
    isDynamicVolume: { value: () => true },
    dimensions: { value: [1, 1, 3] },
    getDimensionGroupSliceImageIds: { value: () => slices },
  });
  expect(readScalarData(volume, 1)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it('reads a volume only while every image is in: not before, not without one, and after a retry', () => {
  const { FULL_RESOLUTION } = Enums.ImageQualityStatus;
  const loaded = new Set<number>();
  const loadStatus = { loaded: false, loading: false, cancelled: false };
  const volume = {
    imageIds: ['a', 'b'],
    loadStatus,
    getImageQuality: (index: number) => (loaded.has(index) ? FULL_RESOLUTION : undefined),
    voxelManager: { numberOfComponents: 1, getCompleteScalarDataArray: () => [1, 2] },
  } as never;
  expect(readScalarData(volume)).toBeUndefined();
  loadStatus.loading = true;
  loaded.add(0);
  expect(readScalarData(volume)).toBeUndefined();
  // The load ends without the second image.
  loadStatus.loading = false;
  expect(readScalarData(volume)).toBeUndefined();
  loaded.add(1);
  loadStatus.loaded = true;
  expect(readScalarData(volume)).toEqual([1, 2]);
  // A volume that holds its voxels itself has no load.
  expect(readScalarData({ voxelManager: (volume as any).voxelManager } as never)).toEqual([1, 2]);
});

it('uses the acquired image when there is no volume', () => {
  const viewport = Object.assign(Object.create(PlanarViewport.prototype), {
    getDisplaySets: () => [{ displaySetId: 'source', options: {} }],
    getSourceDisplaySetId: () => 'source',
    getCurrentImageId: () => 'image-3',
  });
  expect(getLayerSource(viewport, 'source').imageId).toBe('image-3');
  expect(getLayerSource(viewport, 'missing')).toBeUndefined();
});
