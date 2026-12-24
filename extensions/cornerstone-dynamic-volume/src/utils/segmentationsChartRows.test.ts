let mockGuid = 0;
jest.mock('@ohif/core', () => ({
  // The series records no time: the chart is drawn over the dimension group numbers.
  DicomMetadataStore: { getInstanceByImageId: () => undefined },
  utils: { guid: () => `chart-${++mockGuid}` },
}));
// The mean of the liver in each dimension group; timeData.test.ts reads Cornerstone's labelmaps.
jest.mock('./timeData', () => ({
  ...jest.requireActual('./timeData'),
  readSegmentMeansInTime: () => ({
    segments: [{ segmentationId: 'liver', segmentIndex: 1, label: 'Liver', means: [1, 2, 3] }],
  }),
}));

import DisplaySetService from '@ohif/core/src/services/DisplaySetService/DisplaySetService';

import {
  createDynamicVolume,
  deliverDimensionGroup,
  removeVolume,
} from '../__tests__/dynamicVolumeFixture';
import { cancelSegmentationsChart, showSegmentationsChart } from './segmentationsChart';

/**
 * The chart rows in the catalog of OHIF's display set service, with
 * Cornerstone's 4D volume and cache. Only the grid, the segmentations and the
 * means of a segment are stand-ins.
 */
const VOLUME_ID = 'cornerstoneStreamingDynamicImageVolume:chartRows';

const pt4d: AppTypes.DisplaySet = {
  displaySetInstanceUID: 'pt4d',
  StudyInstanceUID: 'study',
  isDynamicVolume: true,
  volumeId: VOLUME_ID,
  instances: [],
};

const liver = { segmentationId: 'liver', label: 'Liver', source: { displaySetId: 'pt4d' } };

/** The display set services of a test; each ends its session after the test. */
const catalogs: DisplaySetService[] = [];

/** The 4D series, of which the dimension groups given have loaded. */
function loadVolume(loaded = [1, 2, 3]) {
  const volume = createDynamicVolume({ volumeId: VOLUME_ID, numDimensionGroups: 3 });
  loaded.forEach(group => deliverDimensionGroup(volume, group));
  return volume;
}

/**
 * A viewer of the 4D series, with the chart pane in its grid. While `hold`
 * is set, the grid keeps each content of the chart pane pending until the
 * test settles it.
 */
function createViewer() {
  const displaySetService = new DisplaySetService();
  displaySetService.addDisplaySets(pt4d);
  catalogs.push(displaySetService);
  const pending = new Map<string, () => void>();
  const grid = { hold: false };
  const viewports = new Map([['seriesChart', { viewportId: 'seriesChart' }]]);
  const viewportGridService = {
    getState: () => ({ viewports }),
    getLayoutState: () => ({ viewports }),
    getLoadState: () => undefined,
    getActiveViewportId: () => 'ptAxial',
    open: jest.fn(async (_viewportId: string, source: string) => {
      if (grid.hold) {
        await new Promise<void>(resolve => pending.set(source, resolve));
      }
      return { status: 'opened' };
    }),
  };
  const services = {
    displaySetService,
    viewportGridService,
    segmentationService: {
      getSegmentations: () => [liver],
      getSegmentation: (segmentationId: string) => (segmentationId === 'liver' ? liver : undefined),
      getSegmentColor: () => [255, 0, 0, 255],
    },
    uiNotificationService: { show: jest.fn() },
  };
  const servicesManager = { services } as unknown as AppTypes.ServicesManager;
  return {
    displaySetService,
    servicesManager,
    grid,
    /** The UIDs of the charts that the grid was asked to show, in order. */
    assigned: () => viewportGridService.open.mock.calls.map(([, source]) => source),
    /** Settles the pending content of a chart. */
    settle: (displaySetInstanceUID: string) => pending.get(displaySetInstanceUID)?.(),
    show: () => showSegmentationsChart({ servicesManager }),
    charts: () =>
      displaySetService
        .getActiveDisplaySets()
        .filter(row => row.Modality === 'CHT')
        .map(row => row.displaySetInstanceUID)
        .sort(),
  };
}

/** Lets the requests whose awaits ended run on. */
async function flush() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

/** The UIDs that a display set service removed, from now on. */
function recordRemovals(displaySetService: DisplaySetService): string[] {
  const removed: string[] = [];
  displaySetService.subscribe(
    displaySetService.EVENTS.DISPLAY_SETS_REMOVED,
    ({ displaySetInstanceUIDs }: { displaySetInstanceUIDs: string[] }) =>
      removed.push(...displaySetInstanceUIDs)
  );
  return removed;
}

afterEach(() => {
  catalogs.splice(0).forEach(displaySetService => displaySetService.onModeExit());
  removeVolume(VOLUME_ID);
});

describe('the chart rows of a viewer', () => {
  it('replace one another in the catalog of the viewer', async () => {
    loadVolume();
    const viewer = createViewer();
    const first = await viewer.show();
    const removed = recordRemovals(viewer.displaySetService);

    const second = await viewer.show();

    expect(second.displaySetInstanceUID).not.toBe(first.displaySetInstanceUID);
    expect(removed).toEqual([first.displaySetInstanceUID]);
    expect(viewer.charts()).toEqual([second.displaySetInstanceUID]);
  });

  it('leave a display set that another owner put under the UID of the chart they replace', async () => {
    loadVolume();
    const viewer = createViewer();
    const first = await viewer.show();
    const other: AppTypes.DisplaySet = {
      displaySetInstanceUID: first.displaySetInstanceUID,
      StudyInstanceUID: 'study',
      Modality: 'OT',
      instances: [],
    };
    viewer.displaySetService.addDisplaySets(other);
    const removed = recordRemovals(viewer.displaySetService);

    const second = await viewer.show();

    expect(removed).toEqual([]);
    expect(viewer.displaySetService.getDisplaySetByUID(first.displaySetInstanceUID)).toBe(other);
    expect(viewer.charts()).toEqual([second.displaySetInstanceUID]);
    // The next chart replaces the one that showed after it.
    const third = await viewer.show();
    expect(removed).toEqual([second.displaySetInstanceUID]);
    expect(viewer.charts()).toEqual([third.displaySetInstanceUID]);
    expect(viewer.displaySetService.getDisplaySetByUID(first.displaySetInstanceUID)).toBe(other);
  });

  it('replace the chart of an earlier request that the pane took first', async () => {
    loadVolume();
    const viewer = createViewer();
    viewer.grid.hold = true;
    const early = viewer.show();
    const late = viewer.show();
    await flush();
    const [earlyUID, lateUID] = viewer.assigned();
    const removed = recordRemovals(viewer.displaySetService);

    viewer.settle(earlyUID);
    await flush();
    viewer.settle(lateUID);

    // A request that waits for its pane is not overtaken by a later one that waits too.
    expect((await early).displaySetInstanceUID).toBe(earlyUID);
    expect((await late).displaySetInstanceUID).toBe(lateUID);
    expect(removed).toEqual([earlyUID]);
    expect(viewer.charts()).toEqual([lateUID]);
  });

  it('remove the chart of a request when the pane took the chart of a later request first', async () => {
    loadVolume();
    const viewer = createViewer();
    viewer.grid.hold = true;
    const early = viewer.show();
    await flush();
    viewer.grid.hold = false;
    const late = await viewer.show();
    const [earlyUID] = viewer.assigned();
    const removed = recordRemovals(viewer.displaySetService);

    viewer.settle(earlyUID);

    await expect(early).resolves.toBeUndefined();
    expect(removed).toEqual([earlyUID]);
    expect(viewer.charts()).toEqual([late.displaySetInstanceUID]);
    // And the next chart replaces the later one.
    const next = await viewer.show();
    expect(removed).toEqual([earlyUID, late.displaySetInstanceUID]);
    expect(viewer.charts()).toEqual([next.displaySetInstanceUID]);
  });

  it('show nothing when the session of the viewer ended while the pane took the chart', async () => {
    loadVolume();
    const viewer = createViewer();
    await viewer.show();
    viewer.grid.hold = true;
    const shown = viewer.show();
    await flush();
    const [, pendingUID] = viewer.assigned();

    // The extension exits first; the display set service ends the session after it.
    cancelSegmentationsChart(viewer.servicesManager);
    viewer.displaySetService.onModeExit();
    viewer.settle(pendingUID);

    await expect(shown).resolves.toBeUndefined();
    expect(viewer.charts()).toEqual([]);
    // The next session starts with no chart to replace.
    viewer.displaySetService.addDisplaySets(pt4d);
    viewer.grid.hold = false;
    const removed = recordRemovals(viewer.displaySetService);
    const next = await viewer.show();
    expect(removed).toEqual([]);
    expect(viewer.charts()).toEqual([next.displaySetInstanceUID]);
  });

  it('are the rows of their viewer: the charts of another viewer replace none of them', async () => {
    loadVolume();
    const viewer = createViewer();
    const other = createViewer();
    const first = await viewer.show();
    const theirs = await other.show();
    const removed = recordRemovals(viewer.displaySetService);

    const second = await viewer.show();

    expect(removed).toEqual([first.displaySetInstanceUID]);
    expect(viewer.charts()).toEqual([second.displaySetInstanceUID]);
    expect(other.charts()).toEqual([theirs.displaySetInstanceUID]);
  });

  it('of a viewer that waits for its 4D series show when another viewer exits', async () => {
    const volume = loadVolume([1, 2]);
    const viewer = createViewer();
    const other = createViewer();
    const mine = viewer.show();
    const theirs = other.show();
    await flush();

    cancelSegmentationsChart(other.servicesManager);
    other.displaySetService.onModeExit();
    deliverDimensionGroup(volume, 3);

    await expect(theirs).resolves.toBeUndefined();
    const chart = await mine;
    expect(chart).toBeDefined();
    expect(viewer.charts()).toEqual([chart.displaySetInstanceUID]);
    expect(other.charts()).toEqual([]);
  });
});
