const mockVolumes = new Map<string, Record<string, unknown>>();
/** The images of the cache: those of each dimension group that loaded. */
const mockImages = new Map<string, { columns: number; rows: number; suv?: boolean }>();
const mockInstances = new Map<string, Record<string, unknown>>();
/** What reading each segmentation in its 4D series gives: its segments, or a refusal. */
const mockReads: Record<string, unknown> = {};
let mockGuid = 0;

// The volumes of these tests are plain objects; the cancel event is Cornerstone's own.
jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  return {
    Enums: actual.Enums,
    eventTarget: actual.eventTarget,
    triggerEvent: actual.triggerEvent,
    cache: {
      getVolume: (volumeId: string) => mockVolumes.get(volumeId),
      getImage: (imageId: string) => mockImages.get(imageId),
    },
    utilities: {
      color: {
        rgbToHex: (r: number, g: number, b: number) =>
          '#' + [r, g, b].map(value => value.toString(16).padStart(2, '0')).join(''),
      },
      getViewportDimensionGroup: () => undefined,
      isPTPrescaledWithSUV: (image: { suv?: boolean }) => !!image.suv,
    },
  };
});
jest.mock('@cornerstonejs/tools', () => ({
  // The default color of a segment index: its row of Cornerstone's table.
  display: {
    defaultSegmentColor: (index: number) => [
      ...jest.requireActual('@cornerstonejs/tools/constants').COLOR_LUT[index],
    ],
  },
  utilities: {
    getPixelValueUnits: (
      modality: string,
      _imageId: string,
      { isSuvScaled }: { isSuvScaled: boolean }
    ) => (modality === 'PT' && isSuvScaled ? 'SUV' : 'raw'),
  },
}));
jest.mock('@ohif/core', () => ({
  DicomMetadataStore: { getInstanceByImageId: (imageId: string) => mockInstances.get(imageId) },
  utils: { guid: () => `guid-${++mockGuid}` },
}));
// The voxels of each segmentation; timeData.test.ts reads Cornerstone's.
jest.mock('./timeData', () => ({
  ...jest.requireActual('./timeData'),
  readSegmentMeansInTime: jest.fn(
    (segmentation: { segmentationId: string }) => mockReads[segmentation.segmentationId]
  ),
}));

import { eventTarget, Enums, triggerEvent } from '@cornerstonejs/core';
import {
  cancelSegmentationsChart,
  getDimensionGroupAxis,
  makeSegmentationsChartDisplaySet,
  showSegmentationsChart,
} from './segmentationsChart';
import { readSegmentMeansInTime } from './timeData';

const PT_VOLUME_ID = 'cornerstoneStreamingDynamicImageVolume:pt4d';
const DWI_VOLUME_ID = 'cornerstoneStreamingDynamicImageVolume:dwi';

type ChartData = {
  series: Array<{ label: string; color: string; points: number[][] }>;
  axis: unknown;
};
const chartDataOf = (chart: unknown) =>
  (chart as { instance: { chartData: ChartData } }).instance.chartData;

/**
 * A 4D volume of three dimension groups of two frames of 4 x 4, at 1 s, 2 min
 * and 1 h (a PET scaled to SUV), or with no time (an MR). The cache holds the
 * images of the groups that loaded.
 */
function addVolume({
  volumeId = PT_VOLUME_ID,
  loaded = [1, 2, 3],
  loading = false,
  timed = true,
} = {}) {
  const callbacks: Array<() => void> = [];
  const times = [1000, 120000, 3600000];
  const prefix = volumeId.split(':')[1];
  const cacheImagesOf = (groups: number[]) =>
    groups.forEach(group =>
      volume
        .getDimensionGroupImageIds(group)
        .forEach(imageId => mockImages.set(imageId, { columns: 4, rows: 4 }))
    );
  const volume = {
    volumeId,
    imageIds: [1, 2, 3].flatMap(group => [`${prefix}:${group}:1`, `${prefix}:${group}:2`]),
    getImageQuality: (index: number) =>
      mockImages.has(volume.imageIds[index]) ? Enums.ImageQualityStatus.FULL_RESOLUTION : undefined,
    dimensions: [4, 4, 2],
    numDimensionGroups: 3,
    metadata: { Modality: timed ? 'PT' : 'MR' },
    scaling: timed ? { PT: { suvbw: 0.001 } } : undefined,
    loadStatus: { loading, loaded: !loading },
    isDynamicVolume: () => true,
    isDimensionGroupLoaded: (group: number) => loaded.includes(group),
    getDimensionGroupImageIds: (group: number) => [`${prefix}:${group}:1`, `${prefix}:${group}:2`],
    getDimensionGroupSliceImageIds: (group: number) => volume.getDimensionGroupImageIds(group),
    load: (callback: () => void) => callbacks.push(callback),
    finishLoading() {
      loaded.splice(0, loaded.length, 1, 2, 3);
      cacheImagesOf(loaded);
      volume.loadStatus = { loading: false, loaded: true };
      callbacks.forEach(callback => callback());
    },
  };
  cacheImagesOf(loaded);
  if (timed) {
    times.forEach((FrameReferenceTime, index) =>
      mockInstances.set(`${prefix}:${index + 1}:1`, { FrameReferenceTime })
    );
  }
  mockVolumes.set(volumeId, volume);
  return volume;
}

/** A segment read in the three dimension groups: its voxels' values. */
const segment = (
  segmentationId: string,
  segmentIndex: number,
  label: string,
  values: number[][]
) => ({
  segmentationId,
  segmentIndex,
  label,
  means:
    values[0]?.map((_, i) => values.reduce((sum, row) => sum + row[i], 0) / values.length) ?? [],
});

function setup({
  segmentations = [
    { segmentationId: 'liver', label: 'Liver', source: { displaySetId: 'pt4d' } },
    { segmentationId: 'empty', label: 'Empty', source: { displaySetId: 'pt4d' } },
    { segmentationId: 'bone', label: 'Bone', source: { displaySetId: 'ct' } },
  ],
} = {}) {
  const displaySets = new Map<string, Record<string, unknown>>([
    [
      'pt4d',
      {
        displaySetInstanceUID: 'pt4d',
        StudyInstanceUID: 'study',
        isDynamicVolume: true,
        volumeId: PT_VOLUME_ID,
      },
    ],
    [
      'dwi',
      {
        displaySetInstanceUID: 'dwi',
        StudyInstanceUID: 'study',
        isDynamicVolume: true,
        volumeId: DWI_VOLUME_ID,
      },
    ],
    ['ct', { displaySetInstanceUID: 'ct', StudyInstanceUID: 'study', volumeId: 'ct-volume' }],
  ]);
  const panes = new Map([['seriesChart', { viewportId: 'seriesChart' }]]);
  const hangingProtocolService = { displaySets: [] };
  const colors = { 1: [255, 0, 0, 255], 2: [0, 0, 255, 255] };
  const services = {
    segmentationService: {
      getSegmentations: () => segmentations,
      getSegmentation: (segmentationId: string) =>
        segmentations.find(row => row.segmentationId === segmentationId),
      getSegmentColor: jest.fn(
        (_viewportId: string, _segmentationId: string, segmentIndex: number) => colors[segmentIndex]
      ),
    },
    displaySetService: {
      getDisplaySetByUID: (uid: string) => displaySets.get(uid),
      addDisplaySets: jest.fn((displaySet: { displaySetInstanceUID: string }) =>
        displaySets.set(displaySet.displaySetInstanceUID, displaySet)
      ),
      deleteDisplaySet: jest.fn((uid: string) => displaySets.delete(uid)),
    },
    viewportGridService: {
      EVENTS: { GRID_STATE_CHANGED: 'grid' },
      subscribe: () => ({ unsubscribe: () => undefined }),
      getState: () => ({ viewports: panes }),
      getLayoutState: () => ({ viewports: panes }),
      getLoadState: () => undefined,
      getActiveViewportId: () => 'fusionAxial',
      open: jest.fn(async () => ({ status: 'opened' })),
    },
    uiNotificationService: { show: jest.fn() },
    hangingProtocolService,
  };
  return { servicesManager: { services } as never, services, panes, displaySets };
}

/** Whether a promise has settled, after the pending microtasks ran. */
async function isSettled(promise: Promise<unknown>) {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true)
  );
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
  return settled;
}

beforeEach(() => {
  // Each setup makes the services of a new viewer, with charts of its own.
  jest.clearAllMocks();
  mockVolumes.clear();
  mockImages.clear();
  mockInstances.clear();
  // Two voxels of the liver, in the three dimension groups; no voxel of the empty one.
  mockReads.liver = {
    segments: [
      segment('liver', 1, 'Liver', [
        [0, 2, 1],
        [0, 4, 3],
      ]),
    ],
  };
  mockReads.empty = { segments: [segment('empty', 1, 'Empty', [])] };
  mockReads.bone = { segments: [segment('bone', 1, 'Bone', [[100, 100, 100]])] };
});

describe('the time axis of a 4D series', () => {
  it('is the frame reference time of each dimension group, in the unit most of them exceed', () => {
    const axis = getDimensionGroupAxis(addVolume() as never);
    expect(axis.label).toBe('Time (m)');
    expect(axis.values).toEqual([1 / 60, 2, 60]);
  });

  it('is the dimension group numbers when the series records no time', () => {
    const volume = addVolume();
    mockInstances.clear();
    expect(getDimensionGroupAxis(volume as never)).toEqual({
      values: [1, 2, 3],
      label: 'Dimension group',
    });
  });
});

describe('the chart of the segmentations', () => {
  it('has a curve for each segment of the 4D series that has voxels: its mean in each group', () => {
    const volume = addVolume();
    const { servicesManager, services } = setup();
    const chart = makeSegmentationsChartDisplaySet({ servicesManager });

    expect(chartDataOf(chart)).toEqual({
      series: [
        {
          label: 'Liver',
          color: '#ff0000',
          points: [
            [1 / 60, 0],
            [2, 3],
            [60, 2],
          ],
        },
      ],
      axis: { x: { label: 'Time (m)' }, y: { label: 'SUV' } },
    });
    // Each segmentation of the 4D series is read in that series; the CT one is not.
    expect(
      (readSegmentMeansInTime as jest.Mock).mock.calls.map(([row, read]) => [
        row.segmentationId,
        read,
      ])
    ).toEqual([
      ['liver', volume],
      ['empty', volume],
    ]);
    expect(services.segmentationService.getSegmentColor).toHaveBeenCalledWith(
      'fusionAxial',
      'liver',
      1
    );
    // A display set of the chart viewport, made in the client and out of the study browser.
    expect(chart).toMatchObject({
      SOPClassHandlerId: '@ohif/extension-default.sopClassHandlerModule.chart',
      Modality: 'CHT',
      StudyInstanceUID: 'study',
      madeInClient: true,
      excludeFromThumbnailBrowser: true,
    });
  });

  it('has a curve for each segment of a segmentation, in the color of the segment', () => {
    addVolume();
    mockReads.liver = {
      segments: [
        segment('liver', 1, 'Organs - Liver', [[1, 1, 1]]),
        segment('liver', 2, 'Organs - Spleen', [[3, 3, 3]]),
      ],
    };
    const { servicesManager } = setup();
    const { series } = chartDataOf(makeSegmentationsChartDisplaySet({ servicesManager }));
    expect(series.map(({ label, color, points }) => [label, color, points[0][1]])).toEqual([
      ['Organs - Liver', '#ff0000', 1],
      ['Organs - Spleen', '#0000ff', 3],
    ]);
  });

  it('numbers a curve label that another curve has', () => {
    addVolume();
    mockReads.empty = { segments: [segment('empty', 1, 'Liver', [[5, 5, 5]])] };
    const { servicesManager } = setup();
    const { series } = chartDataOf(makeSegmentationsChartDisplaySet({ servicesManager }));
    expect(series.map(curve => curve.label)).toEqual(['Liver', 'Liver (2)']);
  });

  it('gives a curve whose segment color an earlier curve has another color of the segment table', () => {
    addVolume();
    // Segment 1 of each segmentation, in the same color, as Cornerstone gives it by default.
    mockReads.empty = { segments: [segment('empty', 1, 'Empty', [[5, 5, 5]])] };
    mockReads.spleen = { segments: [segment('spleen', 2, 'Spleen', [[6, 6, 6]])] };
    const { servicesManager, services } = setup({
      segmentations: [
        { segmentationId: 'liver', label: 'Liver', source: { displaySetId: 'pt4d' } },
        { segmentationId: 'empty', label: 'Empty', source: { displaySetId: 'pt4d' } },
        { segmentationId: 'spleen', label: 'Spleen', source: { displaySetId: 'pt4d' } },
      ],
    });
    services.segmentationService.getSegmentColor.mockImplementation(
      (_viewportId: string, _segmentationId: string, segmentIndex: number) =>
        segmentIndex === 1 ? [221, 84, 84, 255] : [77, 228, 121, 255]
    );
    const { series } = chartDataOf(makeSegmentationsChartDisplaySet({ servicesManager }));
    // The first table color that no curve has: not the spleen's own, which it keeps.
    expect(series.map(({ label, color }) => [label, color])).toEqual([
      ['Liver', '#dd5454'],
      ['Empty', '#a646eb'],
      ['Spleen', '#4de479'],
    ]);
  });

  it('leaves out a segmentation that cannot be read on the grid of its series, and tells the user', async () => {
    addVolume();
    mockReads.empty = { refusal: 'it is not on the grid of the 4D series' };
    const { servicesManager, services } = setup();
    const chart = await showSegmentationsChart({ servicesManager });

    expect(chartDataOf(chart).series.map(curve => curve.label)).toEqual(['Liver']);
    expect(services.uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Not in the chart: Empty (it is not on the grid of the 4D series)',
        type: 'warning',
      })
    );
  });

  it('charts one time axis: a 4D series of other axes is left out', async () => {
    addVolume();
    addVolume({ volumeId: DWI_VOLUME_ID, timed: false });
    mockReads.brain = { segments: [segment('brain', 1, 'Brain', [[7, 8, 9]])] };
    const { servicesManager, services } = setup({
      segmentations: [
        { segmentationId: 'liver', label: 'Liver', source: { displaySetId: 'pt4d' } },
        { segmentationId: 'brain', label: 'Brain', source: { displaySetId: 'dwi' } },
      ],
    });
    const chart = await showSegmentationsChart({ servicesManager });

    expect(chartDataOf(chart)).toMatchObject({
      series: [{ label: 'Liver' }],
      axis: { x: { label: 'Time (m)' }, y: { label: 'SUV' } },
    });
    expect(services.uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Not in the chart: Brain (its 4D series has other axes)' })
    );
  });

  it('is none before the 4D series has loaded, as an unloaded group reads as zeros', () => {
    addVolume({ loaded: [1, 2], loading: true });
    const { servicesManager } = setup();
    expect(makeSegmentationsChartDisplaySet({ servicesManager })).toBeUndefined();
    expect(readSegmentMeansInTime).not.toHaveBeenCalled();
  });

  it('shows in the chart pane through the grid, and leaves the hanging protocol as it was', async () => {
    addVolume();
    const { servicesManager, services, displaySets } = setup();
    const chart = await showSegmentationsChart({ servicesManager });

    expect(chart.excludeFromHangingProtocol).toBe(true);
    expect(services.displaySetService.addDisplaySets).toHaveBeenCalledWith(chart);
    expect(services.viewportGridService.open).toHaveBeenCalledWith(
      'seriesChart',
      chart.displaySetInstanceUID
    );
    expect(services.hangingProtocolService.displaySets).toEqual([]);
    expect(displaySets.has(chart.displaySetInstanceUID)).toBe(true);
    // Nothing was left out.
    expect(services.uiNotificationService.show).not.toHaveBeenCalled();
  });

  it('replaces the chart that the pane showed', async () => {
    addVolume();
    const { servicesManager, services, displaySets } = setup();
    const first = await showSegmentationsChart({ servicesManager });
    const second = await showSegmentationsChart({ servicesManager });

    expect(second.displaySetInstanceUID).not.toBe(first.displaySetInstanceUID);
    expect(services.displaySetService.deleteDisplaySet).toHaveBeenCalledWith(
      first.displaySetInstanceUID
    );
    expect(displaySets.has(first.displaySetInstanceUID)).toBe(false);
  });

  it('waits for the 4D series to load, and then shows', async () => {
    const volume = addVolume({ loaded: [2], loading: true });
    const { servicesManager, services } = setup();
    const shown = showSegmentationsChart({ servicesManager });
    await Promise.resolve();
    expect(services.uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'The chart shows when the 4D series has loaded' })
    );
    expect(services.viewportGridService.open).not.toHaveBeenCalled();

    volume.finishLoading();
    const chart = await shown;
    expect(services.viewportGridService.open).toHaveBeenCalledWith(
      'seriesChart',
      chart.displaySetInstanceUID
    );
  });

  it('stops waiting when the load of its 4D series is cancelled, shows nothing and tells the user', async () => {
    addVolume({ loaded: [2], loading: true });
    const { servicesManager, services } = setup();
    const shown = showSegmentationsChart({ servicesManager });

    // The cancel of another volume does not end the wait.
    triggerEvent(eventTarget, Enums.Events.IMAGE_VOLUME_LOADING_CANCELLED, {
      volumeId: 'cornerstoneStreamingImageVolume:other',
    });
    expect(await isSettled(shown)).toBe(false);

    triggerEvent(eventTarget, Enums.Events.IMAGE_VOLUME_LOADING_CANCELLED, {
      volumeId: PT_VOLUME_ID,
    });
    await expect(shown).resolves.toBeUndefined();
    expect(services.uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'The 4D series has not finished loading', type: 'error' })
    );
    expect(services.displaySetService.addDisplaySets).not.toHaveBeenCalled();
    expect(services.viewportGridService.open).not.toHaveBeenCalled();
  });

  it('shows nothing when the chart pane left the grid while it waited, or the mode exited', async () => {
    const volume = addVolume({ loaded: [2], loading: true });
    const { servicesManager, services, panes } = setup();
    const left = showSegmentationsChart({ servicesManager });
    panes.delete('seriesChart');
    volume.finishLoading();
    await expect(left).resolves.toBeUndefined();

    const again = addVolume({ loaded: [2], loading: true });
    const { servicesManager: next, services: nextServices } = setup();
    const exited = showSegmentationsChart({ servicesManager: next });
    cancelSegmentationsChart(next);
    again.finishLoading();
    await expect(exited).resolves.toBeUndefined();

    expect(services.displaySetService.addDisplaySets).not.toHaveBeenCalled();
    expect(nextServices.viewportGridService.open).not.toHaveBeenCalled();
  });

  it('has no curve of a series of which the cache dropped an image, and tells the user', async () => {
    addVolume();
    mockImages.delete('pt4d:2:2');
    const { servicesManager, services } = setup();
    expect(makeSegmentationsChartDisplaySet({ servicesManager })).toBeUndefined();

    await expect(showSegmentationsChart({ servicesManager })).resolves.toBeUndefined();
    expect(services.uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('are not loaded (dimension group 2)'),
        type: 'error',
      })
    );
    expect(services.viewportGridService.open).not.toHaveBeenCalled();
  });

  it('has no point where the series has no image of a slice of the segment, and tells the user', async () => {
    addVolume();
    const { means, ...liver } = segment('liver', 1, 'Liver', [[1, 2, 3]]);
    mockReads.liver = { segments: [{ ...liver, means: [means[0], undefined, means[2]] }] };
    const { servicesManager, services } = setup();
    const chart = await showSegmentationsChart({ servicesManager });
    expect(chartDataOf(chart).series[0].points.map(([, value]) => value)).toEqual([1, 3]);
    expect(services.uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'warning',
        message: expect.stringContaining('Liver in dimension group 2'),
      })
    );
  });

  it('has no curve of a PET whose images are on two scales, and tells the user', async () => {
    const volume = addVolume();
    volume.scaling = undefined;
    volume.imageIds.slice(0, 1).forEach(id => (mockImages.get(id).suv = true));
    const { servicesManager, services } = setup();
    await expect(showSegmentationsChart({ servicesManager })).resolves.toBeUndefined();
    expect(services.uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Liver (some images') })
    );
  });

  it('leaves the pane empty while no segment has voxels', async () => {
    addVolume();
    mockReads.liver = { segments: [segment('liver', 1, 'Liver', [])] };
    const { servicesManager, services } = setup();
    await expect(showSegmentationsChart({ servicesManager })).resolves.toBeUndefined();
    expect(services.viewportGridService.open).not.toHaveBeenCalled();
  });
});
