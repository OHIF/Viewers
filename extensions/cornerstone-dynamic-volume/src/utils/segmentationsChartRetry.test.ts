let mockGuid = 0;
jest.mock('@ohif/core', () => ({
  // The series records no time: the chart is drawn over the dimension group numbers.
  DicomMetadataStore: { getInstanceByImageId: () => undefined },
  utils: { guid: () => `chart-${++mockGuid}` },
}));

import { Enums, eventTarget, imageLoadPoolManager, triggerEvent } from '@cornerstonejs/core';
import { segmentation as cstSegmentation } from '@cornerstonejs/tools';
import DisplaySetService from '@ohif/core/src/services/DisplaySetService/DisplaySetService';
import ViewportGridService from '@ohif/core/src/services/ViewportGridService/ViewportGridService';

import {
  createDynamicVolume,
  deliverDimensionGroup,
  removeVolume,
  voxelValue,
} from '../__tests__/dynamicVolumeFixture';
import { addLabelmap, paint, removeLabelmaps } from '../__tests__/labelmapFixture';
import type { DynamicVolume } from './dynamicVolume';
import { cancelSegmentationsChart, showSegmentationsChart } from './segmentationsChart';

/**
 * The chart after images of its 4D series failed, with the volume, the cache and the labelmaps
 * of Cornerstone, and the grid and the catalog of OHIF.
 */
const { IMAGE_VOLUME_LOADING_COMPLETED } = Enums.Events;
const VOXELS = [1, 8];

const volumeIdOf = (id: string) => `cornerstoneStreamingDynamicImageVolume:${id}`;
const series = (id: string): AppTypes.DisplaySet => ({
  displaySetInstanceUID: id,
  StudyInstanceUID: 'study',
  isDynamicVolume: true,
  volumeId: volumeIdOf(id),
  instances: [],
});
const meanOf = (group: number) =>
  VOXELS.reduce((sum, index) => sum + Math.fround(voxelValue(group, index)), 0) / VOXELS.length;

/** Ends the requests of a dimension group as a server that refuses its images does. */
const failGroup = (volume: DynamicVolume, group: number) =>
  volume
    .getDimensionGroupImageIds(group)
    .forEach(imageId => volume.errorCallback(imageId, true, new Error('500')));

/** A 4D series of three dimension groups, of which the last failed. */
function addSeries(id: string, failed = [3]) {
  const volume = createDynamicVolume({ volumeId: volumeIdOf(id), numDimensionGroups: 3 });
  [1, 2, 3].forEach(group =>
    failed.includes(group) ? failGroup(volume, group) : deliverDimensionGroup(volume, group)
  );
  return volume;
}

/** What Retry in a pane does: the same volume asks again for what it lacks. */
function retry(volume: DynamicVolume, end: (volume: DynamicVolume, group: number) => void) {
  volume.load();
  end(volume, 3);
}

/** Lets the grid announce a change, which it does in a task of its own. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

const viewers: Array<{ exit: () => void }> = [];

function createViewer(ids = ['pt4d']) {
  const displaySetService = new DisplaySetService();
  displaySetService.addDisplaySets(...ids.map(series));
  const services = {
    displaySetService,
    segmentationService: {
      getSegmentations: () => cstSegmentation.state.getSegmentations(),
      getSegmentation: (id: string) => cstSegmentation.state.getSegmentation(id),
      getSegmentColor: () => [255, 0, 0, 255],
    },
    uiNotificationService: { show: jest.fn() },
  } as unknown as AppTypes.Services;
  const servicesManager = { services } as unknown as AppTypes.ServicesManager;
  const grid = new ViewportGridService({ servicesManager });
  services.viewportGridService = grid;
  const layout = (...viewportIds: string[]) =>
    grid.setLayout({
      numRows: 1,
      numCols: viewportIds.length,
      findOrCreateViewport: (position: number) => ({
        viewportOptions: { viewportId: viewportIds[position] },
        displaySetInstanceUIDs: [],
      }),
    } as never);
  grid.onModeEnter();
  layout('fusionAxial', 'seriesChart');
  const open = jest.spyOn(grid, 'open');
  const viewer = {
    grid,
    layout,
    open,
    told: services.uiNotificationService.show as jest.Mock,
    show: () => showSegmentationsChart({ servicesManager }),
    exit: () => {
      cancelSegmentationsChart(servicesManager);
      grid.onModeExit();
      displaySetService.onModeExit();
    },
    charts: () => displaySetService.getActiveDisplaySets().filter(row => row.Modality === 'CHT'),
    /** The curves of the chart that the pane shows, by their points. */
    curves: () => {
      const source = grid.get('seriesChart')?.source;
      const row = source ? displaySetService.getDisplaySetByUID(source) : undefined;
      const instance = row?.instance as {
        chartData?: { series: Array<{ points: number[][] }> };
      };
      return instance?.chartData?.series.map(({ points }) => points);
    },
  };
  viewers.push(viewer);
  return viewer;
}

/** The points of a segment in the three dimension groups, when every image is there. */
const complete = () =>
  [1, 2, 3].map(group => [group, expect.closeTo(meanOf(group), 3) as unknown as number]);

/** The listeners for the end of a load that are still there. */
function trackListeners() {
  const active = new Set<unknown>();
  const add = eventTarget.addEventListener.bind(eventTarget);
  const remove = eventTarget.removeEventListener.bind(eventTarget);
  jest.spyOn(eventTarget, 'addEventListener').mockImplementation((type, listener) => {
    if (type === IMAGE_VOLUME_LOADING_COMPLETED) {
      active.add(listener);
    }
    return add(type, listener);
  });
  jest.spyOn(eventTarget, 'removeEventListener').mockImplementation((type, listener) => {
    if (type === IMAGE_VOLUME_LOADING_COMPLETED) {
      active.delete(listener);
    }
    return remove(type, listener);
  });
  return active;
}

let listeners: Set<unknown>;
let volume: DynamicVolume;

beforeEach(() => {
  listeners = trackListeners();
  volume = addSeries('pt4d');
  addLabelmap(volume, 'liver', { label: 'Liver', source: { displaySetId: 'pt4d' } });
  paint('liver', 1, VOXELS);
});

afterEach(() => {
  viewers.splice(0).forEach(viewer => viewer.exit());
  expect(listeners.size).toBe(0);
  removeLabelmaps();
  ['pt4d', 'dwi'].forEach(id => removeVolume(volumeIdOf(id)));
  jest.restoreAllMocks();
});

describe('the chart of a 4D series of which images failed', () => {
  it('shows after a Retry that brings them, without another request', async () => {
    const viewer = createViewer();
    await expect(viewer.show()).resolves.toBeUndefined();
    expect(viewer.curves()).toBeUndefined();
    const told = viewer.told.mock.calls.length;
    (imageLoadPoolManager.addRequest as jest.Mock).mockClear();

    // The server still refuses. The reader is not told again, and can try again.
    retry(volume, failGroup);
    await settle();
    expect(viewer.open).not.toHaveBeenCalled();

    retry(volume, deliverDimensionGroup);
    await settle();
    expect(viewer.curves()).toEqual([complete()]);
    expect(viewer.open).toHaveBeenCalledTimes(1);
    expect(viewer.told).toHaveBeenCalledTimes(told);
    // Only the two Retries asked for images: the four of the group, each time.
    expect(imageLoadPoolManager.addRequest).toHaveBeenCalledTimes(8);
    expect(listeners.size).toBe(0);
  });

  it('replaces the chart without the series by one with it', async () => {
    const other = addSeries('dwi', []);
    addLabelmap(other, 'brain', { label: 'Brain', source: { displaySetId: 'dwi' } });
    paint('brain', 1, VOXELS);
    const viewer = createViewer(['pt4d', 'dwi']);
    const partial = await viewer.show();
    expect(viewer.curves()).toEqual([complete()]);

    // The load of a series that is complete changes nothing.
    triggerEvent(eventTarget, IMAGE_VOLUME_LOADING_COMPLETED, { volumeId: other.volumeId });
    expect(viewer.open).toHaveBeenCalledTimes(1);

    retry(volume, deliverDimensionGroup);
    await settle();
    expect(viewer.curves()).toEqual([complete(), complete()]);
    expect(viewer.charts()).toHaveLength(1);
    expect(viewer.charts()).not.toContain(partial);
  });

  it('shows the series that a Retry brings, and says nothing again of the one that still lacks images', async () => {
    const other = addSeries('dwi');
    addLabelmap(other, 'brain', { label: 'Brain', source: { displaySetId: 'dwi' } });
    paint('brain', 1, VOXELS);
    const viewer = createViewer(['pt4d', 'dwi']);
    await viewer.show();
    const told = viewer.told.mock.calls.length;

    retry(volume, deliverDimensionGroup);
    await settle();
    expect(viewer.curves()).toEqual([complete()]);
    expect(viewer.told).toHaveBeenCalledTimes(told);

    retry(other, deliverDimensionGroup);
    await settle();
    expect(viewer.curves()).toEqual([complete(), complete()]);
    expect(viewer.charts()).toHaveLength(1);
  });

  it('shows one chart when one Retry brings two series', async () => {
    const other = addSeries('dwi');
    addLabelmap(other, 'brain', { label: 'Brain', source: { displaySetId: 'dwi' } });
    paint('brain', 1, VOXELS);
    const viewer = createViewer(['pt4d', 'dwi']);
    await viewer.show();

    volume.load();
    other.load();
    deliverDimensionGroup(volume, 3);
    await settle();
    expect(viewer.open).not.toHaveBeenCalled();
    deliverDimensionGroup(other, 3);
    await settle();
    expect(viewer.curves()).toEqual([complete(), complete()]);
    expect(viewer.open).toHaveBeenCalledTimes(1);
  });

  it('shows the series that a Retry brings after another one failed again', async () => {
    const other = addSeries('dwi');
    addLabelmap(other, 'brain', { label: 'Brain', source: { displaySetId: 'dwi' } });
    paint('brain', 1, VOXELS);
    const viewer = createViewer(['pt4d', 'dwi']);
    await viewer.show();

    volume.load();
    other.load();
    failGroup(volume, 3);
    deliverDimensionGroup(other, 3);
    await settle();
    expect(viewer.curves()).toEqual([complete()]);
    // The one that failed can still come.
    retry(volume, deliverDimensionGroup);
    await settle();
    expect(viewer.curves()).toEqual([complete(), complete()]);
  });

  it('waits for its pane while another one fills the grid', async () => {
    const viewer = createViewer();
    await viewer.show();
    viewer.grid.toggleOneUp();
    retry(volume, deliverDimensionGroup);
    await settle();
    expect(viewer.open).not.toHaveBeenCalled();

    viewer.grid.toggleOneUp();
    await settle();
    expect(viewer.curves()).toEqual([complete()]);
  });

  it('does not come back from one-up when another volume took the id of the one that recovered', async () => {
    const viewer = createViewer();
    await viewer.show();
    viewer.grid.toggleOneUp();
    retry(volume, deliverDimensionGroup);
    await settle();
    expect(listeners.size).toBe(1);

    removeVolume(volume.volumeId);
    const left = listeners.size;
    // The pane is back before the other volume has loaded.
    volume = createDynamicVolume({ volumeId: volumeIdOf('pt4d'), numDimensionGroups: 3 });
    viewer.grid.toggleOneUp();
    await settle();
    [1, 2, 3].forEach(group => deliverDimensionGroup(volume, group));
    await settle();
    expect(viewer.open).not.toHaveBeenCalled();
    expect(left).toBe(0);
  });

  it('still comes for another series when one of them left the cache', async () => {
    const other = addSeries('dwi');
    addLabelmap(other, 'brain', { label: 'Brain', source: { displaySetId: 'dwi' } });
    paint('brain', 1, VOXELS);
    const viewer = createViewer(['pt4d', 'dwi']);
    await viewer.show();
    removeVolume(volume.volumeId);
    expect(listeners.size).toBe(1);

    retry(other, deliverDimensionGroup);
    await settle();
    expect(viewer.curves()).toEqual([complete()]);
  });

  it('leaves the pane to a series that it took while the request waited for a load', async () => {
    const viewer = createViewer();
    volume.load();
    const shown = viewer.show();
    await viewer.grid.open('seriesChart', 'pt4d');
    deliverDimensionGroup(volume, 3);
    await expect(shown).resolves.toBeUndefined();
    await settle();
    expect(viewer.grid.get('seriesChart').source).toBe('pt4d');
    expect(viewer.charts()).toEqual([]);
  });

  it('is the one of the last request, in each viewer that still waits', async () => {
    const viewer = createViewer();
    const other = createViewer();
    await Promise.all([viewer.show(), viewer.show(), other.show()]);
    other.exit();
    retry(volume, deliverDimensionGroup);
    await settle();
    expect(viewer.curves()).toEqual([complete()]);
    expect(viewer.open).toHaveBeenCalledTimes(1);
    expect(other.open).not.toHaveBeenCalled();
  });

  type Viewer = ReturnType<typeof createViewer>;
  it.each<[string, (viewer: Viewer) => void | Promise<void>]>([
    [
      'the pane left the layout, also when its id comes back',
      async viewer => {
        viewer.layout('ptAxial', 'fusionAxial');
        await settle();
        expect(listeners.size).toBe(0);
        viewer.layout('fusionAxial', 'seriesChart');
      },
    ],
    ['the pane took a series', viewer => void viewer.grid.open('seriesChart', 'pt4d')],
    [
      'the mode exited',
      viewer => {
        viewer.exit();
        expect(listeners.size).toBe(0);
      },
    ],
    [
      'the load was stopped',
      () => {
        volume.load();
        volume.cancelLoading();
        expect(listeners.size).toBe(0);
      },
    ],
    [
      'another volume has the id of the one that failed',
      () => {
        removeVolume(volume.volumeId);
        // The wait ends with the volume, not with the next load.
        expect(listeners.size).toBe(0);
        volume = addSeries('pt4d');
      },
    ],
  ])('does not come after a later load when %s', async (_case, change) => {
    const viewer = createViewer();
    await viewer.show();
    await change(viewer);
    await settle();
    viewer.open.mockClear();

    retry(volume, deliverDimensionGroup);
    await settle();
    expect(viewer.open).not.toHaveBeenCalled();
    expect(viewer.charts()).toEqual([]);
    expect(listeners.size).toBe(0);
  });
});
