/**
 * The unit of a PET, with Cornerstone's own volume, cache and loader: images that state the factor
 * the loader used, as the DICOM loader does, and factors that come or change later.
 */
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  eventTarget,
  Enums,
  imageLoader,
  imageLoadPoolManager,
  metaData,
  triggerEvent,
  volumeLoader,
  type Types,
} from '@cornerstonejs/core';
import { act, renderHook } from '@testing-library/react';

import { usePetUnit } from '../Panels/useAssignedPet';
import getThresholdValues from './getThresholdValue';
import { getDisplaySetVolume, getPetUnit } from './petVolume';

const mockListeners = new Set<() => void>();
jest.mock('@ohif/core', () => {
  const displaySetService = {
    EVENTS: { DISPLAY_SET_UPDATED: 'updated' },
    subscribe: (_event: string, listener: () => void) => {
      mockListeners.add(listener);
      return { unsubscribe: () => mockListeners.delete(listener) };
    },
  };
  return { useSystem: () => ({ servicesManager: { services: { displaySetService } } }) };
});

const FACTOR = 0.01;
const factors = new Map<string, number>();
const provider = (type: string, imageId: string) => {
  if (typeof imageId !== 'string' || !imageId.startsWith('pet:')) {
    return undefined;
  }
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: 2,
        columns: 2,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, Number(imageId.split(':')[2])],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        frameOfReferenceUID: 'FOR',
      };
    case 'imagePixelModule':
      return {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 0,
        photometricInterpretation: 'MONOCHROME2',
      };
    case 'generalSeriesModule':
      return { modality: 'PT', seriesInstanceUID: 'pet' };
    case 'modalityLutModule':
      return { rescaleSlope: 2, rescaleIntercept: 0 };
    case 'scalingModule':
      return factors.has(imageId) ? { suvbw: factors.get(imageId) } : {};
    default:
      return undefined;
  }
};
HTMLCanvasElement.prototype.getContext = (() => null) as never;
volumeLoader.registerVolumeLoader('petVolume', cornerstoneStreamingImageVolumeLoader as never);

/** Loads an image with the factor of the moment, which the image states from then on. */
function load(imageId: string): Types.IImage {
  const suvbw = factors.get(imageId);
  const image = imageLoader.createAndCacheLocalImage(imageId, {
    scalarData: new Float32Array(4).fill(200 * (suvbw ?? 1)),
    dimensions: [2, 2],
    spacing: [1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    frameOfReferenceUID: 'FOR',
  } as never);
  image.preScale = {
    enabled: true,
    scaled: true,
    scalingParameters: { modality: 'PT', rescaleSlope: 2, rescaleIntercept: 0, suvbw } as never,
  };
  return image;
}

let count = 0;
const newSeries = () => {
  const name = `s${++count}`;
  const imageIds = [0, 1, 2].map(slice => `pet:${name}:${slice}`);
  return { imageIds, volumeId: `petVolume:${name}` };
};
const setFactor = (imageIds: string[], factor?: number) =>
  imageIds.forEach(id => (factor ? factors.set(id, factor) : factors.delete(id)));

/** Mounts a PET as a pane does, and brings the images that are not in yet. */
async function mount({ imageIds, volumeId }: ReturnType<typeof newSeries>) {
  const volume = (await volumeLoader.createAndCacheVolume(volumeId, { imageIds })) as any;
  volume.load();
  volume.getImageLoadRequests(0);
  imageIds.forEach(id => volume.successCallback(id, cache.getImage(id) ?? load(id)));
  return volume as Types.IImageVolume;
}

const range = (ptUnit: 'SUV' | 'native') =>
  ({ strategy: 'range', ptUnit, ptLower: 1, ptUpper: 5, ctLower: 0, ctUpper: 1 }) as const;

beforeAll(() => metaData.addProvider(provider, 100000));
afterAll(() => metaData.removeProvider(provider));
beforeEach(() => {
  jest.spyOn(imageLoadPoolManager, 'addRequest').mockImplementation(() => undefined);
});
afterEach(() => {
  cache.purgeCache();
  factors.clear();
  mockListeners.clear();
  jest.restoreAllMocks();
});

describe('the unit of a PET', () => {
  /** What the panel says, and in which unit a range is accepted. */
  function check(series: ReturnType<typeof newSeries>, volume: Types.IImageVolume) {
    const { result, unmount } = renderHook(() => usePetUnit(series as never));
    const unit = result.current;
    unmount();
    const accepted = (['SUV', 'native'] as const).filter(
      ptUnit => !!getThresholdValues([], volume, range(ptUnit))
    );
    return { unit, accepted, states: !!(volume.scaling?.PT as { suvbw?: number })?.suvbw };
  }

  it('is SUV when every image has a factor, and native when none has', async () => {
    const scaled = newSeries();
    setFactor(scaled.imageIds, FACTOR);
    expect(check(scaled, await mount(scaled))).toEqual({
      unit: 'SUV',
      accepted: ['SUV'],
      states: true,
    });
    const raw = newSeries();
    expect(check(raw, await mount(raw))).toEqual({
      unit: 'native',
      accepted: ['native'],
      states: false,
    });
  });

  it('is mixed when only some have one, or when one was loaded before the factors came', async () => {
    const some = newSeries();
    setFactor(some.imageIds.slice(0, 2), FACTOR);
    const nothing = { unit: 'mixed', accepted: [] as string[], states: false };
    // 2, 2 and 200: no range means the same in all of them.
    expect(check(some, await mount(some))).toEqual(nothing);

    const early = newSeries();
    load(early.imageIds[0]);
    setFactor(early.imageIds, FACTOR);
    expect(check(early, await mount(early))).toEqual(nothing);

    // A reload evicts the images: all of them load with the factor of now.
    cache.removeVolumeLoadObject(early.volumeId);
    early.imageIds.forEach(id => cache.removeImageLoadObject(id, { force: true }));
    expect(check(early, await mount(early))).toMatchObject({ unit: 'SUV', accepted: ['SUV'] });
  });

  it('is mixed for pixels in SUV by a factor that is not the one of now', async () => {
    const series = newSeries();
    setFactor(series.imageIds, FACTOR);
    const volume = await mount(series);
    setFactor(series.imageIds, FACTOR * 2);
    // Cornerstone still says SUV, since every image has a factor.
    expect(check(series, volume)).toEqual({ unit: 'mixed', accepted: [], states: true });
  });

  it('is the one that the images will load with, before they load', async () => {
    const series = newSeries();
    setFactor(series.imageIds, FACTOR);
    expect(getPetUnit(series.imageIds)).toBe('SUV');
    const volume = await volumeLoader.createAndCacheVolume(series.volumeId, {
      imageIds: series.imageIds,
    });
    expect(volume.scaling).toBeUndefined();
    expect(getPetUnit(series.imageIds, volume as never)).toBe('SUV');
  });

  it('is what a volume that an application made says', () => {
    const volume = { scaling: { PT: { suvbw: 1 } } } as unknown as Types.IImageVolume;
    expect(getPetUnit(undefined, volume)).toBe('SUV');
    expect(getPetUnit(undefined, {} as never)).toBe('native');
  });
});

describe('usePetUnit', () => {
  it('stays the same through a reload with new patient data, which evicts the old pixels', async () => {
    const series = newSeries();
    setFactor(series.imageIds, FACTOR);
    await mount(series);
    const seen: string[] = [];
    const { unmount } = renderHook(() => {
      const unit = usePetUnit(series as never);
      seen.push(unit);
      return unit;
    });
    await act(async () => {
      setFactor(series.imageIds, FACTOR * 2);
      // The panel hears of the reload first, then the viewport service evicts.
      mockListeners.forEach(listener => listener());
      cache.removeVolumeLoadObject(series.volumeId);
      series.imageIds.forEach(id => cache.removeImageLoadObject(id, { force: true }));
    });
    await act(async () => void (await mount(series)));
    expect(new Set(seen)).toEqual(new Set(['SUV']));
    unmount();
    expect(mockListeners.size).toBe(0);
  });

  it('is the new one as soon as the old pixels are evicted, before the others load', async () => {
    // Loaded in the units of the file, before the factors came.
    const series = newSeries();
    await mount(series);
    const { result } = renderHook(() => usePetUnit(series as never));
    expect(result.current).toBe('native');
    await act(async () => {
      setFactor(series.imageIds, FACTOR);
      mockListeners.forEach(listener => listener());
      cache.removeVolumeLoadObject(series.volumeId);
      series.imageIds.forEach(id => cache.removeImageLoadObject(id, { force: true }));
    });
    expect(result.current).toBe('SUV');
  });

  it('follows a load that ends with images on two scales', async () => {
    const series = newSeries();
    setFactor(series.imageIds, FACTOR);
    const { result } = renderHook(() => usePetUnit(series as never));
    expect(result.current).toBe('SUV');
    factors.delete(series.imageIds[1]);
    load(series.imageIds[1]);
    factors.set(series.imageIds[1], FACTOR);
    act(() => {
      triggerEvent(eventTarget, Enums.Events.IMAGE_VOLUME_LOADING_COMPLETED, {
        volumeId: series.volumeId,
      });
    });
    expect(result.current).toBe('mixed');
  });
});

it('finds the volume that a display set names, else the one that holds its images', async () => {
  const series = newSeries();
  const volume = await mount(series);
  expect(getDisplaySetVolume(series as never)).toBe(volume);
  expect(getDisplaySetVolume({ ...series, volumeId: 'gone' } as never)).toBe(volume);
  expect(
    getDisplaySetVolume({ volumeId: 'gone', imageIds: ['pet:none:0'] } as never)
  ).toBeUndefined();
  expect(getDisplaySetVolume(undefined)).toBeUndefined();
});
