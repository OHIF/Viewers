import { PlanarViewport, StreamingDynamicImageVolume, cache } from '@cornerstonejs/core';
import { calculateHistogram } from './histogram';
import { getHistogramSource, readScalarData } from './utils';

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
  });
  jest.spyOn(cache, 'getVolume').mockReturnValue(volume);
  const viewport = Object.assign(Object.create(PlanarViewport.prototype), {
    getVolumeIds: () => ['v1', 'v2'],
    getDisplaySetIdForVolumeId: id => (id === 'v1' ? 'ct' : 'pt'),
    getViewState: () => ({ dimensionGroupNumber: 1 }),
    getSourceDisplaySetId: () => 'ct',
  });
  const source = getHistogramSource(viewport, 'pt');
  expect(cache.getVolume).toHaveBeenCalledWith('v2');
  expect(readScalarData(source.volume, source.group)).toEqual([1, 10]);
  expect(readScalarData(volume, 2)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  expect(volume.dimensionGroupNumber).toEqual(2);
  expect(getHistogramSource(viewport, 'other')).toBeUndefined();
});

it('uses the acquired image when there is no volume', () => {
  const viewport = Object.assign(Object.create(PlanarViewport.prototype), {
    getVolumeIds: () => [],
    getSourceDisplaySetId: () => 'source',
    getCurrentImageId: () => 'image-3',
  });
  expect(getHistogramSource(viewport, 'source').imageId).toBe('image-3');
  expect(getHistogramSource(viewport, 'missing')).toBeUndefined();
});
