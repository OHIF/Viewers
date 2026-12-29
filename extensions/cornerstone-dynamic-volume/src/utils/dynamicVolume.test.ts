import { cache } from '@cornerstonejs/core';
import {
  createDynamicVolume,
  deliverDimensionGroup,
  removeVolume,
} from '../__tests__/dynamicVolumeFixture';
import {
  describeMissingGroups,
  describeWaitingGroups,
  findPaneShowing,
  getOwnDimensionGroup,
  getSegmentationDynamicDisplaySet,
  getShownDimensionGroup,
  getUnloadedDimensionGroups,
  paneShows,
  selectDynamicDisplaySet,
  showDimensionGroup,
  whenDynamicVolumeLoaded,
} from './dynamicVolume';

function dynamicVolume(dimensionGroupNumber = 3) {
  return {
    volumeId: 'cornerstoneStreamingDynamicImageVolume:pt4d',
    numDimensionGroups: 20,
    dimensionGroupNumber,
    isDynamicVolume: () => true,
  } as never;
}

function viewport(ownGroup?: number) {
  const state = { dimensionGroupNumber: ownGroup };
  return {
    type: 'planar',
    getViewState: () => state,
    setViewState: jest.fn(patch => Object.assign(state, patch)),
    getViewReference: () => ({}),
    render: jest.fn(),
  } as never;
}

/** A 4D volume of which `loaded` groups have loaded, and that loads while `loading`. */
function loadingVolume(loaded: number[], loading = true) {
  const callbacks: Array<() => void> = [];
  return {
    numDimensionGroups: 4,
    loadStatus: { loading, loaded: false },
    isDimensionGroupLoaded: (group: number) => loaded.includes(group),
    load: jest.fn((callback: () => void) => callbacks.push(callback)),
    finish() {
      loaded.splice(0, loaded.length, 1, 2, 3, 4);
      callbacks.forEach(callback => callback());
    },
  };
}

describe('the dimension group of a pane', () => {
  it('is its own when it has chosen one, else the shared one of the volume', () => {
    const volume = dynamicVolume(3);
    expect(getOwnDimensionGroup(viewport(10), volume)).toBe(10);
    expect(getOwnDimensionGroup(viewport(), volume)).toBeUndefined();
    expect(getOwnDimensionGroup(viewport(21), volume)).toBeUndefined();
    expect(getShownDimensionGroup(undefined, volume)).toBe(3);
  });

  it('moves alone in a pinned pane, and leaves the shared group as it was', () => {
    const volume = dynamicVolume(3) as { dimensionGroupNumber: number };
    const pinned = viewport(10) as unknown as {
      setViewState: jest.Mock;
      render: jest.Mock;
    };
    showDimensionGroup(pinned as never, volume as never, 12);
    expect(pinned.setViewState).toHaveBeenCalledWith({ dimensionGroupNumber: 12 });
    expect(pinned.render).toHaveBeenCalled();
    expect(volume.dimensionGroupNumber).toBe(3);
  });

  it('moves the shared group in a pane that follows the volume', () => {
    const volume = dynamicVolume(3) as { dimensionGroupNumber: number };
    const following = viewport() as unknown as { setViewState: jest.Mock };
    showDimensionGroup(following as never, volume as never, 7);
    expect(following.setViewState).not.toHaveBeenCalled();
    expect(volume.dimensionGroupNumber).toBe(7);
  });

  it('ignores a dimension group that the volume does not have', () => {
    const volume = dynamicVolume(3) as { dimensionGroupNumber: number };
    showDimensionGroup(undefined, volume as never, 0);
    showDimensionGroup(undefined, volume as never, 21);
    showDimensionGroup(undefined, volume as never, 2.5);
    expect(volume.dimensionGroupNumber).toBe(3);
  });
});

describe('the load of a 4D volume', () => {
  it('names the dimension groups that have not loaded, of a range or of the volume', () => {
    const volume = loadingVolume([2, 3]);
    expect(getUnloadedDimensionGroups(volume as never)).toEqual([1, 4]);
    expect(getUnloadedDimensionGroups(volume as never, [2, 3])).toEqual([]);
    expect(getUnloadedDimensionGroups(volume as never, [3, 4])).toEqual([4]);
  });

  it('resolves when the load that runs ends, and starts no load', async () => {
    const volume = loadingVolume([2]);
    let done = false;
    const loaded = whenDynamicVolumeLoaded(volume as never).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    volume.finish();
    await loaded;
    expect(done).toBe(true);
    expect(volume.load).toHaveBeenCalledTimes(1);
  });

  it('resolves at once for a loaded volume, and never for one that does not load', async () => {
    const loaded = loadingVolume([1, 2, 3, 4], false);
    await expect(whenDynamicVolumeLoaded(loaded as never)).resolves.toBeUndefined();
    expect(loaded.load).not.toHaveBeenCalled();

    const dropped = loadingVolume([1], false);
    expect(whenDynamicVolumeLoaded(dropped as never)).toBeUndefined();
    expect(dropped.load).not.toHaveBeenCalled();
  });
});

describe('what the user is told of images that are not in', () => {
  const volumeId = 'cornerstoneStreamingDynamicImageVolume:told';
  const partOf = (volume: ReturnType<typeof createDynamicVolume>) => {
    deliverDimensionGroup(volume, 1);
    const [first, ...rest] = volume.getDimensionGroupImageIds(2);
    volume.errorCallback(first, true, new Error('HTTP 500'));
    return rest;
  };
  let volume: ReturnType<typeof createDynamicVolume>;
  beforeEach(() => (volume = createDynamicVolume({ volumeId, numDimensionGroups: 2 })));
  afterEach(() => {
    removeVolume(volumeId);
    jest.restoreAllMocks();
  });

  it('names Retry only for a load that ended without them, or an image that the cache dropped', () => {
    const rest = partOf(volume);
    expect(describeMissingGroups(volume)).toBe('The 4D series has not finished loading');
    rest.forEach(imageId => volume.errorCallback(imageId, true, new Error('HTTP 500')));
    const retry =
      'Some images of the 4D series are not loaded (dimension group 2). Select Retry in a viewport that shows it.';
    expect(describeMissingGroups(volume)).toBe(retry);

    volume.load();
    expect(describeMissingGroups(volume)).toBe('The 4D series has not finished loading');
    deliverDimensionGroup(volume, 2);
    expect(describeMissingGroups(volume)).toBeUndefined();
    cache.removeImageLoadObject(volume.getDimensionGroupImageIds(2)[0], { force: true });
    expect(describeMissingGroups(volume)).toBe(retry);
  });

  it('says that a load was stopped, and promises no Retry', () => {
    deliverDimensionGroup(volume, 1);
    volume.cancelLoading();
    expect(describeMissingGroups(volume)).toBe(
      'Some images of the 4D series are not loaded (dimension group 2). Its load was stopped.'
    );
  });

  it('says the same in the panel', () => {
    expect(describeWaitingGroups(2, 'incomplete')).toContain('2 of the dimension groups');
    expect(describeWaitingGroups(2, 'incomplete')).toContain('Select Retry');
    expect(describeWaitingGroups(2, 'stopped')).toContain('was stopped');
    for (const state of ['stopped', 'loading', 'idle', undefined] as const) {
      expect(describeWaitingGroups(2, state)).not.toContain('Retry');
    }
    expect(describeWaitingGroups(2, 'loading')).toBe(
      'Loading 2 of the dimension groups to compute'
    );
  });
});

describe('the pane to open a display set in, in place of another', () => {
  const panes = new Map([
    ['ctAxial', { viewportId: 'ctAxial', content: { viewportId: 'ctAxial', source: 'ct' } }],
    [
      'fusionAxial',
      {
        viewportId: 'fusionAxial',
        content: { viewportId: 'fusionAxial', source: 'ct', layers: [{ displaySetId: 'pt4d' }] },
      },
    ],
    ['ptAxial', { viewportId: 'ptAxial', content: { viewportId: 'ptAxial', source: 'pt4d' } }],
    ['seriesChart', { viewportId: 'seriesChart' }],
  ]) as never;

  it('is the active pane when it draws the display set, as its source or a layer', () => {
    expect(findPaneShowing(panes, 'pt4d', 'ptAxial')).toBe('ptAxial');
    expect(findPaneShowing(panes, 'pt4d', 'fusionAxial')).toBe('fusionAxial');
  });

  it('is the first pane that draws it, else none', () => {
    expect(findPaneShowing(panes, 'pt4d', 'ctAxial')).toBe('fusionAxial');
    expect(findPaneShowing(panes, 'pt4d', null)).toBe('fusionAxial');
    expect(findPaneShowing(panes, 'computed', 'ptAxial')).toBeUndefined();
    expect(paneShows(undefined, 'pt4d')).toBe(false);
  });
});

describe('the 4D series of a segmentation', () => {
  const rows = {
    pt4d: { displaySetInstanceUID: 'pt4d', isDynamicVolume: true },
    computed: { displaySetInstanceUID: 'computed', referencedDisplaySetInstanceUID: 'pt4d' },
    ct: { displaySetInstanceUID: 'ct' },
  } as unknown as Record<string, AppTypes.DisplaySet>;
  const byUID = (uid: string) => rows[uid];

  it('is the 4D series it was drawn over, directly or through its computed image', () => {
    expect(getSegmentationDynamicDisplaySet({ source: { displaySetId: 'pt4d' } }, byUID)).toBe(
      rows.pt4d
    );
    expect(getSegmentationDynamicDisplaySet({ source: { displaySetId: 'computed' } }, byUID)).toBe(
      rows.pt4d
    );
  });

  it('is none for a segmentation of another series, or with no source', () => {
    expect(
      getSegmentationDynamicDisplaySet({ source: { displaySetId: 'ct' } }, byUID)
    ).toBeUndefined();
    expect(getSegmentationDynamicDisplaySet({}, byUID)).toBeUndefined();
    expect(getSegmentationDynamicDisplaySet(undefined, byUID)).toBeUndefined();
  });
});

describe('selection of a dynamic series', () => {
  const row = (displaySetInstanceUID: string, options = {}) =>
    ({
      displaySetInstanceUID,
      StudyInstanceUID: 'study',
      ...options,
    }) as AppTypes.DisplaySet;
  const ct = row('ct');
  const first = row('pt1', { isDynamicVolume: true });
  const second = row('pt2', { isDynamicVolume: true });
  const computed = row('computed', { referencedDisplaySetInstanceUID: 'pt2' });
  const catalog = [ct, first, second, computed];
  const pane = { viewportId: 'pane', source: 'ct' };

  it('uses the active source, fusion layer or computed reference', () => {
    expect(selectDynamicDisplaySet(catalog, { ...pane, source: 'pt2' })).toBe(second);
    expect(selectDynamicDisplaySet(catalog, { ...pane, layers: [{ displaySetId: 'pt2' }] })).toBe(
      second
    );
    expect(selectDynamicDisplaySet(catalog, { ...pane, source: 'computed' })).toBe(second);
  });

  it('refuses ambiguous and unrelated studies', () => {
    expect(selectDynamicDisplaySet(catalog, pane)).toBeUndefined();
    expect(selectDynamicDisplaySet([ct, first], pane)).toBe(first);
    expect(
      selectDynamicDisplaySet(
        [ct, row('prior', { isDynamicVolume: true, StudyInstanceUID: 'other' })],
        pane
      )
    ).toBeUndefined();
  });
});
