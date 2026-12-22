/**
 * The parametric map handler against the installed Cornerstone 6 cache,
 * volume loader, metadata and display set registry. The data source serves a
 * Part 10 map; three source images have metadata only.
 */
import { cache, displaySetRegistry, Enums, eventTarget, metaData } from '@cornerstonejs/core';

import { DisplaySetService } from '@ohif/core';
import { extendPmapDisplaySet } from './getSopClassHandlerModule';
import { ADC_UNITS, FOR, adcDataset, sopOf, toPart10 } from './__fixtures__/parametricMapFixtures';

const MR_SERIES = '1.2.3.4.5';
const sourceIds = [0, 1, 2].map(index => `mr:${index}`);
/** The same images as a WADO-URI data source names them. */
const wadoUriIds = [0, 1, 2].map(index => `wadouri:https://server/mr/${index}`);

function sourceMetadata(type: string, imageId: string) {
  const match =
    typeof imageId === 'string' && /^(?:mr:|wadouri:https:\/\/server\/mr\/)(\d)$/.exec(imageId);
  if (!match) {
    return undefined;
  }
  const index = Number(match[1]);
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: 2,
        columns: 2,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, index * 2],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        frameOfReferenceUID: FOR,
      };
    case 'generalImageModule':
      return { sopInstanceUID: sopOf(index) };
    default:
      return undefined;
  }
}

let fetches: number;
const part10 = toPart10(adcDataset());

const displaySetService = new DisplaySetService();
let source: AppTypes.DisplaySet;
const servicesManager = {
  services: {
    displaySetService,
    uiNotificationService: { show: jest.fn() },
  },
} as unknown as AppTypes.ServicesManager;
const retrievePart10 = jest.fn(async () => {
  fetches += 1;
  return part10;
});
const extensionManager = {
  getActiveDataSource: () => [{ retrieve: { part10: retrievePart10 } }],
  getDataSources: (name: string) =>
    name === 'maps' ? [{ retrieve: { part10: retrievePart10 } }] : [],
} as unknown as AppTypes.ExtensionManager;

function pmapDisplaySet() {
  const instance = adcDataset();
  const displaySet = {
    displaySetInstanceUID: `pmap-ds-${fetches}-${displaySetService.getActiveDisplaySets().length}`,
    instance,
    instances: [instance],
    handler: 'parametricMap',
  } as unknown as AppTypes.DisplaySet;
  extendPmapDisplaySet(displaySet, { servicesManager, extensionManager });
  displaySetService.addDisplaySets(displaySet);
  return displaySet;
}

/** What a released map could leave behind: its volume, its images and their metadata. */
function leftovers(volumeId: string, imageIds: string[]) {
  return {
    volume: !!cache.getVolume(volumeId),
    images: imageIds.filter(imageId => cache.getImage(imageId)),
    series: imageIds.filter(imageId => metaData.get('generalSeriesModule', imageId)),
    voiLut: imageIds.filter(imageId => metaData.get('voiLutModule', imageId)),
  };
}
const NOTHING_LEFT = { volume: false, images: [], series: [], voiLut: [] };

beforeAll(() => {
  metaData.addProvider(sourceMetadata, 10000);
});

beforeEach(() => {
  fetches = 0;
  retrievePart10.mockClear();
  source = {
    displaySetInstanceUID: 'mr-ds',
    SeriesInstanceUID: MR_SERIES,
    isReconstructable: true,
    // In display order, which the volume sorts along the scan axis.
    imageIds: [...sourceIds].reverse(),
    instances: [0, 1, 2].map(index => ({
      SOPInstanceUID: sopOf(index),
      SeriesInstanceUID: MR_SERIES,
    })),
  } as unknown as AppTypes.DisplaySet;
  displaySetService.addDisplaySets(source);
});

afterEach(() => {
  displaySetService.onModeExit();
});

describe('parametric map load', () => {
  it('uses the owning data source and passes the shared load signal', async () => {
    const row = pmapDisplaySet();
    row.dataSourceName = 'maps';
    await displaySetService.load(row.displaySetInstanceUID);
    expect(retrievePart10).toHaveBeenCalledWith({
      instance: row.instance,
      signal: expect.any(AbortSignal),
    });
  });

  it('never reads a map from the active data source when the owner is missing', async () => {
    const row = pmapDisplaySet();
    row.dataSourceName = 'missing';
    await expect(displaySetService.load(row.displaySetInstanceUID)).rejects.toThrow(/part 10/i);
    expect(fetches).toBe(0);
  });

  it('has just one registry writer, including when the registration needs restoring', async () => {
    const map = pmapDisplaySet();
    const id = map.displaySetInstanceUID;
    const write = jest.spyOn(displaySetRegistry, 'add');
    try {
      await displaySetService.load(id);
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(id, map);
      const volume = cache.getVolume(map.volumeId);
      displaySetRegistry.remove(id);
      await displaySetService.load(id);
      expect(displaySetRegistry.get(id)).toBe(map);
      expect(write).toHaveBeenCalledTimes(2);
      expect(cache.getVolume(map.volumeId)).toBe(volume);
      expect(fetches).toBe(1);
    } finally {
      write.mockRestore();
    }
  });

  it('does not replace or unregister a descriptor that another owner registered with this ID', async () => {
    const map = pmapDisplaySet();
    const id = map.displaySetInstanceUID;
    const foreign = { imageIds: ['foreign'] };
    displaySetRegistry.add(id, foreign);
    try {
      await expect(displaySetService.load(id)).rejects.toThrow(/registered/);
      expect(fetches).toBe(0);
      expect(displaySetRegistry.get(id)).toBe(foreign);
      displaySetService.deleteDisplaySet(id);
      expect(displaySetRegistry.get(id)).toBe(foreign);
    } finally {
      displaySetRegistry.remove(id);
    }
  });

  it('registers a volume of real-world values under its display set', async () => {
    const displaySet = pmapDisplaySet() as AppTypes.DisplaySet & {
      units?: unknown;
      valueRange?: number[];
    };
    expect(displaySet.referencedDisplaySetInstanceUID).toBe('mr-ds');
    expect(displaySet.isLoaded).toBe(false);

    await displaySetService.load(displaySet.displaySetInstanceUID, {});

    const id = displaySet.displaySetInstanceUID;
    expect(displaySetRegistry.get(id)).toBe(displaySet);
    expect(displaySet.isLoaded).toBe(true);
    expect(displaySet.units).toEqual(ADC_UNITS);
    const volume = cache.getVolume(displaySet.volumeId);
    expect(volume.dimensions).toEqual([2, 2, 3]);
    expect(volume.metadata.Modality).toBe('PMAP');
    const slices = volume.imageIds.map(imageId =>
      Array.from(cache.getImage(imageId).getPixelData())
    );
    expect(slices).toEqual(
      [
        [0.7, 0.8, 0.9, 1],
        [0, 0, 0, 0],
        [1.5, 1, 0, 2.5],
      ].map(slice => slice.map(value => Math.fround(value)))
    );
    // Each slice keeps the exact source image it is on.
    expect(volume.imageIds.map(imageId => cache.getImage(imageId).referencedImageId)).toEqual(
      sourceIds
    );
    expect(volume.metadata.VOILUTFunction).toBe('LINEAR_EXACT');
    const [voi] = volume.metadata.voiLut;
    expect(voi.windowCenter - voi.windowWidth / 2).toBeCloseTo(0);
    expect(voi.windowCenter + voi.windowWidth / 2).toBeCloseTo(2.5);

    // A second load keeps the volume.
    await displaySetService.load(displaySet.displaySetInstanceUID, {});
    expect(cache.getVolume(displaySet.volumeId)).toBe(volume);
    expect(fetches).toBe(1);
  });

  it('leaves the image order of the display set it references as it is', async () => {
    // A WADO-URI sort reverses the array it is given: these are in reverse z order.
    const displayOrder = [...wadoUriIds].reverse();
    source.imageIds = [...displayOrder];
    const displaySet = pmapDisplaySet();

    await displaySetService.load(displaySet.displaySetInstanceUID, {});

    expect(source.imageIds).toEqual(displayOrder);
    const volume = cache.getVolume(displaySet.volumeId);
    expect(volume.imageIds.map(imageId => cache.getImage(imageId).referencedImageId)).toEqual(
      wadoUriIds
    );
    expect(Array.from(cache.getImage(volume.imageIds[2]).getPixelData())).toEqual(
      [1.5, 1, 0, 2.5].map(value => Math.fround(value))
    );
  });

  it('registers nothing when aborted, and releases everything at mode exit', async () => {
    const displaySet = pmapDisplaySet();
    const controller = new AbortController();
    controller.abort();

    await expect(
      displaySetService.load(displaySet.displaySetInstanceUID, { signal: controller.signal })
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(displaySetRegistry.get(displaySet.displaySetInstanceUID)).toBeUndefined();

    await displaySetService.load(displaySet.displaySetInstanceUID, {});
    const { volumeId } = displaySet;
    const imageIds = cache.getVolume(volumeId).imageIds;
    expect(leftovers(volumeId, imageIds).series).toEqual(imageIds);
    displaySetService.onModeExit();

    expect(displaySetRegistry.get(displaySet.displaySetInstanceUID)).toBeUndefined();
    expect(leftovers(volumeId, imageIds)).toEqual(NOTHING_LEFT);
    expect(displaySet.isLoaded).toBe(false);
  });

  it('checks ownership again when the descriptor changes during decoding', async () => {
    const displaySet = pmapDisplaySet();
    const id = displaySet.displaySetInstanceUID;
    const volumeId = `parametricMap:${id}`;
    const foreign = { imageIds: ['foreign'] };
    try {
      await expect(
        displaySetService.load(id, {
          onProgress: ({ fraction }) => {
            if (fraction === 0.9) {
              displaySetRegistry.add(id, foreign);
            }
          },
        })
      ).rejects.toThrow(/another owner/);
      expect(displaySetRegistry.get(id)).toBe(foreign);
      expect(
        leftovers(
          volumeId,
          [0, 1, 2].map(i => `${volumeId}:${i}`)
        )
      ).toEqual(NOTHING_LEFT);
    } finally {
      displaySetRegistry.remove(id);
    }
  });

  it('releases a late result even when a caller loaded the row without a signal', async () => {
    const row = pmapDisplaySet();
    const id = row.displaySetInstanceUID;
    const volumeId = `parametricMap:${id}`;
    const imageIds = [0, 1, 2].map(index => `${volumeId}:${index}`);
    const removeAfterVolumeAdded = () => displaySetService.deleteDisplaySet(id);
    const event = Enums.Events.VOLUME_CACHE_VOLUME_ADDED;
    eventTarget.addEventListener(event, removeAfterVolumeAdded);
    try {
      await expect(row.load()).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      eventTarget.removeEventListener(event, removeAfterVolumeAdded);
    }
    expect(leftovers(volumeId, imageIds)).toEqual(NOTHING_LEFT);
    expect(row.isLoaded).toBe(false);
    const before = fetches;
    await expect(row.load()).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetches).toBe(before);
    displaySetService.addDisplaySets(row);
    await displaySetService.load(id);
    expect(row.isLoaded).toBe(true);
  });

  it('releases what it made when aborted after making its images', async () => {
    const displaySet = pmapDisplaySet();
    const controller = new AbortController();
    const volumeId = `parametricMap:${displaySet.displaySetInstanceUID}`;
    const imageIds = [0, 1, 2].map(index => `${volumeId}:${index}`);

    const abortAfterVolumeAdded = () => controller.abort();
    const event = Enums.Events.VOLUME_CACHE_VOLUME_ADDED;
    eventTarget.addEventListener(event, abortAfterVolumeAdded);
    try {
      await expect(
        displaySetService.load(displaySet.displaySetInstanceUID, { signal: controller.signal })
      ).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      eventTarget.removeEventListener(event, abortAfterVolumeAdded);
    }

    expect(displaySetRegistry.get(displaySet.displaySetInstanceUID)).toBeUndefined();
    expect(leftovers(volumeId, imageIds)).toEqual(NOTHING_LEFT);
    expect(displaySet.isLoaded).toBe(false);

    // A later load starts again from nothing.
    await displaySetService.load(displaySet.displaySetInstanceUID, {});
    expect(displaySet.isLoaded).toBe(true);
  });

  it('releases the old map immediately when another row replaces it under the same id', async () => {
    const map = pmapDisplaySet();
    const id = map.displaySetInstanceUID;
    await displaySetService.load(id);
    const volumeId = map.volumeId;
    const ids = cache.getVolume(volumeId).imageIds;
    const replacement: AppTypes.DisplaySet = {
      displaySetInstanceUID: id,
      StudyInstanceUID: map.StudyInstanceUID,
      instances: [],
      isDerivedDisplaySet: true,
      imageIds: ['mr:0'],
    };
    displaySetService.addDisplaySets(replacement);
    expect(displaySetRegistry.get(id)).toBe(replacement);
    expect(leftovers(volumeId, ids)).toEqual(NOTHING_LEFT);
    expect(map.isLoaded).toBe(false);
  });

  it('does not release another viewer’s parametric map on entry or exit', async () => {
    const map = pmapDisplaySet();
    await displaySetService.load(map.displaySetInstanceUID);
    const another = new DisplaySetService();
    another.init({ getModuleEntry: () => undefined }, []);
    another.onModeExit();
    expect(map.isLoaded).toBe(true);
    expect(cache.getVolume(map.volumeId)).toBeDefined();
  });

  it('releases the map of a display set that leaves the catalog', async () => {
    const kept = pmapDisplaySet();
    const removed = pmapDisplaySet();
    await displaySetService.load(kept.displaySetInstanceUID, {});
    await displaySetService.load(removed.displaySetInstanceUID, {});
    const { volumeId } = removed;
    const imageIds = cache.getVolume(volumeId).imageIds;

    displaySetService.deleteDisplaySet(removed.displaySetInstanceUID);

    expect(leftovers(volumeId, imageIds)).toEqual(NOTHING_LEFT);
    expect(removed.volumeId).toBeUndefined();
    expect(removed.isLoaded).toBe(false);
    // The other map stays.
    expect(kept.isLoaded).toBe(true);
    expect(displaySetRegistry.get(kept.displaySetInstanceUID)).toBe(kept);

    displaySetService.addDisplaySets(removed);
    expect(displaySetRegistry.get(removed.displaySetInstanceUID)).toBeUndefined();
    await displaySetService.load(removed.displaySetInstanceUID);
    expect(removed.isLoaded).toBe(true);
    expect(removed.volumeId).toEqual(volumeId);
  });

  it('refuses a map whose source images are not in the viewer', async () => {
    displaySetService.deleteDisplaySet(source.displaySetInstanceUID);
    const displaySet = pmapDisplaySet();

    await expect(displaySetService.load(displaySet.displaySetInstanceUID, {})).rejects.toThrow(
      'are not in the viewer'
    );
    expect(fetches).toBe(0);
  });
});
