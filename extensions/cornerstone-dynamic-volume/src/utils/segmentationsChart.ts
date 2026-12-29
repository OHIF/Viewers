import { utils } from '@ohif/core';
import { cache, Enums, eventTarget, utilities as csUtils, type Types } from '@cornerstonejs/core';
import { display as cstDisplay, utilities as cstUtils } from '@cornerstonejs/tools';
import { utils as cornerstoneUtils } from '@ohif/extension-cornerstone';

import {
  allDimensionGroups,
  describeMissingGroups,
  getDynamicVolume,
  type DynamicVolume,
  getMissingDimensionGroups,
  getUnloadedDimensionGroups,
  hasMixedUnits,
  whenDynamicVolumeLoaded,
} from './dynamicVolume';
import {
  describeGroupsWithoutValues,
  distinctLabels,
  getDimensionGroupTimes,
  getSegmentationName,
  groupSegmentationsBySeries,
  readSegmentMeansInTime,
} from './timeData';
import { SEGMENTATIONS_CHART_VIEWPORT_ID } from '../getHangingProtocolModule';

/** The chart handler of the default extension: its viewport draws `instance.chartData`. */
const CHART_SOP_CLASS_HANDLER_ID = '@ohif/extension-default.sopClassHandlerModule.chart';
const CHART_MODALITY = 'CHT';
/** The private SOP class UID of chart data. */
const CHART_SOP_CLASS_UID = '1.9.451.13215.7.3.2.7.6.1';
const CHART_SERIES_DESCRIPTION = 'Segmentation chart series data';
const CHART_SERIES_NUMBER = 100;

const TIME_UNITS = ['ms', 's', 'm', 'h'];
const TIME_UNIT_DIVISORS = [1000, 60, 60];

type ChartPoint = [number, number];
type ChartSeries = { label: string; points: ChartPoint[]; color: string };
type ChartAxis = { x: { label: string }; y: { label: string } };

/** The instance of a chart: the chart viewport of the default extension draws `chartData`. */
type ChartInstance = NonNullable<AppTypes.DisplaySet['instance']> & {
  chartData: { series: ChartSeries[]; axis: ChartAxis };
};

/** The display set of a chart, made in the client. */
type ChartDisplaySet = AppTypes.DisplaySet & {
  SOPClassUID: string;
  sopClassUids: string[];
  loading: boolean;
  instance: ChartInstance;
};

/**
 * The charts of the catalog of one display set service (one viewer): the
 * number of the last request, so that a later request wins over one that
 * waits for its 4D series to load, the chart that the chart pane shows, with
 * the number of the request that showed it, and what ends the wait of the last
 * request for a retry of the images that failed.
 */
type ChartSession = {
  request: number;
  shown?: { chart: ChartDisplaySet; request: number };
  stopWaiting?: () => void;
};

const chartSessions = new WeakMap<AppTypes.DisplaySetService, ChartSession>();

function chartSessionOf(displaySetService: AppTypes.DisplaySetService): ChartSession {
  let session = chartSessions.get(displaySetService);
  if (!session) {
    session = { request: 0 };
    chartSessions.set(displaySetService, session);
  }
  return session;
}

/** Whether the catalog holds a chart as its row, and not another display set under its UID. */
function holdsRow(displaySetService: AppTypes.DisplaySetService, chart: ChartDisplaySet): boolean {
  return displaySetService.getDisplaySetByUID(chart.displaySetInstanceUID) === chart;
}

/** Removes a chart from the catalog; a display set that took its UID stays. */
function removeChart(displaySetService: AppTypes.DisplaySetService, chart: ChartDisplaySet): void {
  if (holdsRow(displaySetService, chart)) {
    displaySetService.deleteDisplaySet(chart.displaySetInstanceUID);
  }
}

/**
 * The x axis of a 4D volume: the time of each dimension group, in the unit
 * that more than half of them exceed, or the dimension group numbers when the
 * series records no time.
 */
export function getDimensionGroupAxis(volume: DynamicVolume): {
  values: number[];
  label: string;
} {
  const times = getDimensionGroupTimes(volume);
  if (times) {
    const converted = convertTimeUnit(times.values, times.unit);
    return { values: converted.values, label: `Time (${converted.unit})` };
  }
  return { values: allDimensionGroups(volume), label: 'Dimension group' };
}

/** Moves times to a larger unit while more than half of them exceed it. */
function convertTimeUnit(values: number[], unit: string): { values: number[]; unit: string } {
  let index = TIME_UNITS.indexOf(unit);
  let divisor = 1;
  while (index !== -1 && index < TIME_UNITS.length - 1) {
    const next = divisor * TIME_UNIT_DIVISORS[index];
    if (values.filter(value => value > next).length <= values.length / 2) {
      break;
    }
    divisor = next;
    index++;
  }
  return {
    values: divisor > 1 ? values.map(value => value / divisor) : values,
    unit: index === -1 ? unit : TIME_UNITS[index],
  };
}

/** The unit of the values of a 4D volume: SUV for a PET that the loader scaled to SUV. */
function getValueUnit(volume: DynamicVolume): string {
  const imageId = volume.imageIds[0];
  const modality = (volume.metadata as { Modality?: string })?.Modality;
  return cstUtils.getPixelValueUnits(modality, imageId, {
    isPreScaled: true,
    isSuvScaled: !!(volume as { scaling?: { PT?: { suvbw?: number } } }).scaling?.PT?.suvbw,
  });
}

/** Preserve the mask color when possible and distinguish curves that share a color. */
function distinctColors(colors: string[]): string[] {
  const reserved = new Set(colors);
  const seen = new Set<string>();
  let next = 1;
  return colors.map(color => {
    if (!seen.has(color)) {
      seen.add(color);
      return color;
    }
    // Walk the palette once, reserving all original and substitute colors.
    // At most two choices per curve can be taken. Bound the search in case
    // the palette wraps before a free color is found.
    while (next <= 2 * colors.length) {
      const [r, g, b] = cstDisplay.defaultSegmentColor(next++);
      const candidate = csUtils.color.rgbToHex(r, g, b);
      if (!reserved.has(candidate)) {
        reserved.add(candidate);
        return candidate;
      }
    }
    return color;
  });
}

/** The date and the time, as DICOM DA and TM in UTC. */
function now(): { date: string; time: string } {
  const iso = new Date().toISOString();
  return {
    date: iso.slice(0, 10).replace(/-/g, ''),
    time: iso.slice(11, 19).replace(/:/g, ''),
  };
}

/** The 4D series of the segmentations of the session, and the segmentations drawn over each. */
function groupBySeries(servicesManager: AppTypes.ServicesManager) {
  const { segmentationService, displaySetService } = servicesManager.services;
  return groupSegmentationsBySeries(segmentationService.getSegmentations(), {
    getSegmentation: segmentationId => segmentationService.getSegmentation(segmentationId),
    getDisplaySetByUID: uid => displaySetService.getDisplaySetByUID(uid),
  });
}

/**
 * The curves of the segments of the 4D series, and what the chart leaves out.
 * Every 4D series of the chart shares its axes: the first series with a curve
 * sets them, and a series of another time unit or value unit is left out.
 */
function makeChart(servicesManager: AppTypes.ServicesManager): {
  chart?: ChartDisplaySet;
  leftOut: string[];
} {
  const { segmentationService, viewportGridService } = servicesManager.services;
  const viewportId = viewportGridService.getActiveViewportId();

  const series: ChartSeries[] = [];
  const leftOut: string[] = [];
  let axis: ChartAxis | undefined;
  let dynamicDisplaySet: AppTypes.DisplaySet | undefined;
  for (const [displaySet, members] of groupBySeries(servicesManager)) {
    const volume = getDynamicVolume(displaySet);
    if (!volume || getMissingDimensionGroups(volume).length) {
      continue;
    }
    if (hasMixedUnits(volume)) {
      leftOut.push(
        ...members.map(
          member =>
            `${getSegmentationName(member)} (some images of its 4D series are in SUV and others are not)`
        )
      );
      continue;
    }
    const { values: times, label } = getDimensionGroupAxis(volume);
    const curves: ChartSeries[] = [];
    for (const segmentation of members) {
      const read = readSegmentMeansInTime(segmentation, volume);
      if ('refusal' in read) {
        leftOut.push(`${getSegmentationName(segmentation)} (${read.refusal})`);
        continue;
      }
      for (const segment of read.segments) {
        if (!segment.means.length) {
          continue;
        }
        const withoutValues = describeGroupsWithoutValues(
          segment.label,
          allDimensionGroups(volume).filter((_, i) => segment.means[i] === undefined)
        );
        if (withoutValues) {
          leftOut.push(withoutValues);
        }
        const points = segment.means.flatMap((value, i): ChartPoint[] =>
          value === undefined ? [] : [[times[i], value]]
        );
        if (!points.length) {
          continue;
        }
        const color = segmentationService.getSegmentColor(
          viewportId,
          segment.segmentationId,
          segment.segmentIndex
        ) ?? [255, 255, 255, 255];
        curves.push({
          label: segment.label,
          points,
          color: csUtils.color.rgbToHex(color[0], color[1], color[2]),
        });
      }
    }
    if (!curves.length) {
      continue;
    }
    const seriesAxis = { x: { label }, y: { label: getValueUnit(volume) } };
    if (!axis) {
      axis = seriesAxis;
      dynamicDisplaySet = displaySet;
    } else if (axis.x.label !== seriesAxis.x.label || axis.y.label !== seriesAxis.y.label) {
      leftOut.push(...curves.map(curve => `${curve.label} (its 4D series has other axes)`));
      continue;
    }
    series.push(...curves);
  }
  if (!series.length) {
    return { leftOut };
  }
  const labels = distinctLabels(series.map(curve => curve.label));
  const colors = distinctColors(series.map(curve => curve.color));
  series.forEach((curve, index) => {
    curve.label = labels[index];
    curve.color = colors[index];
  });

  const { StudyInstanceUID } = dynamicDisplaySet;
  const { date, time } = now();
  const instance: ChartInstance = {
    SOPClassUID: CHART_SOP_CLASS_UID,
    SOPInstanceUID: utils.guid(),
    SeriesInstanceUID: utils.guid(),
    StudyInstanceUID,
    Modality: CHART_MODALITY,
    SeriesDate: date,
    SeriesTime: time,
    SeriesNumber: CHART_SERIES_NUMBER,
    SeriesDescription: CHART_SERIES_DESCRIPTION,
    chartData: { series, axis },
  };
  const chart: ChartDisplaySet = {
    displaySetInstanceUID: utils.guid(),
    SOPClassHandlerId: CHART_SOP_CLASS_HANDLER_ID,
    SOPClassUID: CHART_SOP_CLASS_UID,
    sopClassUids: [CHART_SOP_CLASS_UID],
    StudyInstanceUID,
    SeriesInstanceUID: instance.SeriesInstanceUID,
    SOPInstanceUID: instance.SOPInstanceUID,
    SeriesDate: date,
    SeriesTime: time,
    SeriesNumber: CHART_SERIES_NUMBER,
    SeriesDescription: CHART_SERIES_DESCRIPTION,
    Modality: CHART_MODALITY,
    instance,
    instances: [instance],
    isReconstructable: false,
    isDerivedDisplaySet: true,
    isLoaded: true,
    loading: false,
    madeInClient: true,
    excludeFromThumbnailBrowser: true,
    excludeFromHangingProtocol: true,
  };
  return { chart, leftOut };
}

/**
 * Makes the chart display set of the segmentations: one curve for each
 * segment that has voxels, its mean in each dimension group of the 4D series
 * it was drawn over (`readSegmentMeansInTime`), in the color of the segment,
 * or in another color of the segment color table when an earlier curve has
 * that color (`distinctColors`). A curve is named after its segmentation, and
 * after its segment too when the segmentation has more than one; a name that
 * another curve has gets a number. Undefined when no segment has voxels. The
 * display set is made in the client and is not a series of the study: it
 * leaves with the session.
 *
 * Every dimension group of the 4D series must be in the cache
 * (`getMissingDimensionGroups`), as an image that is not reads as zeros: a
 * series that is not has no curves. A segmentation that cannot be read on
 * the grid of its series has none either. A curve has no point in a dimension
 * group that has no image of one of the slices of its segment.
 */
export function makeSegmentationsChartDisplaySet({
  servicesManager,
}: {
  servicesManager: AppTypes.ServicesManager;
}): AppTypes.DisplaySet | undefined {
  return makeChart(servicesManager).chart;
}

/** What a pane of the layout shows, and what it is opening. One-up hides a pane, but keeps it. */
type PaneContent = { source?: string; opening?: string };

function readPane(
  { viewportGridService }: AppTypes.Services,
  viewportId: string
): PaneContent | undefined {
  const pane = viewportGridService.getLayoutState().viewports.get(viewportId);
  return (
    pane && {
      source: pane.content?.source,
      opening: viewportGridService.getLoadState(viewportId)?.displaySetId,
    }
  );
}

/** Whether a pane left the layout, or was given something else since `before`. */
function isPaneTaken(now: PaneContent | undefined, before: PaneContent | undefined): boolean {
  return (
    !now ||
    (!!now.source && now.source !== before?.source) ||
    (!!now.opening && now.opening !== before?.opening)
  );
}

/**
 * Shows the chart again once a retry brought the images of 4D series that
 * failed. It asks for no image itself: Retry in a pane loads the same volume
 * again, and Cornerstone announces the end of each load, also of one that
 * failed again. The wait is for these volumes and this content of the pane. It
 * ends when the pane leaves the layout or takes something else, when no retry
 * can bring the images (the load was stopped, the volume left the cache), and
 * with the next request or the mode exit.
 */
function showAfterRetry({
  servicesManager,
  viewportId,
  pane,
  volumes,
  problem,
}: {
  servicesManager: AppTypes.ServicesManager;
  viewportId: string;
  /** What the pane shows while it waits: nothing, or a chart without these series. */
  pane: PaneContent | undefined;
  volumes: DynamicVolume[];
  /** What the user was told of the images. */
  problem: string;
}): void {
  const { displaySetService, viewportGridService } = servicesManager.services;
  const session = chartSessionOf(displaySetService);
  // One can have left the cache since the request read it.
  let waiting = volumes.filter(volume => cache.getVolume(volume.volumeId) === volume);
  let isRecovered = false;

  const showWhenRecovered = () => {
    if (session.stopWaiting !== stop) {
      return;
    }
    if (!waiting.length || isPaneTaken(readPane(servicesManager.services, viewportId), pane)) {
      stop();
    } else if (isRecovered && viewportGridService.getState().viewports.has(viewportId)) {
      void showChart({ servicesManager, viewportId, toldProblem: problem });
    }
  };
  const readVolumes = () => {
    const states = waiting.map(volume => cornerstoneUtils.getVolumeLoadState(volume));
    // One Retry can load several series: one chart shows them all.
    const isLoading = states.includes('loading');
    isRecovered = !isLoading && waiting.some(volume => !getMissingDimensionGroups(volume).length);
    if (!isLoading && !isRecovered) {
      waiting = waiting.filter((_, i) => states[i] === 'incomplete');
    }
  };
  const onLoadEnded = (event: Event) => {
    const { volumeId } = (event as CustomEvent<{ volumeId: string }>).detail;
    if (waiting.some(volume => volume.volumeId === volumeId)) {
      readVolumes();
      showWhenRecovered();
    }
  };
  // Cornerstone tells of a removal just before it, and of no cancel when no load runs.
  const onVolumeRemoved = (event: Event) => {
    const removed = (event as Types.EventTypes.VolumeCacheVolumeRemovedEvent).detail.volume.volume;
    if (waiting.some(volume => volume === removed)) {
      waiting = waiting.filter(volume => volume !== removed);
      readVolumes();
      showWhenRecovered();
    }
  };

  const events: Array<[string, (event: Event) => void]> = [
    [Enums.Events.IMAGE_VOLUME_LOADING_COMPLETED, onLoadEnded],
    [Enums.Events.IMAGE_VOLUME_LOADING_CANCELLED, onLoadEnded],
    [Enums.Events.VOLUME_CACHE_VOLUME_REMOVED, onVolumeRemoved],
  ];
  events.forEach(([name, listener]) => eventTarget.addEventListener(name, listener));
  const { unsubscribe } = viewportGridService.subscribe(
    viewportGridService.EVENTS.GRID_STATE_CHANGED,
    showWhenRecovered
  );
  const stop = () => {
    session.stopWaiting = undefined;
    events.forEach(([name, listener]) => eventTarget.removeEventListener(name, listener));
    unsubscribe();
  };
  session.stopWaiting = stop;
  // A load can have ended, or the pane changed, while the pane took the chart.
  readVolumes();
  showWhenRecovered();
}

/**
 * Shows the chart of the segmentations in a pane, in place of the chart that
 * the pane showed. It waits for the 4D series of the segmentations to load,
 * or for their load to be cancelled, and shows nothing when the pane left the
 * grid or was given something else meanwhile, a later request came, or the
 * mode exited (`cancelSegmentationsChart`). The chart pane stays empty while no
 * segment has voxels. A 4D series that cannot be read after its load (images of it
 * failed, it was cancelled, or the cache dropped images of it) has no curves,
 * and the user is told, as about each segmentation that the chart leaves out.
 * The request ends there. When images failed or left the cache and a retry in
 * another pane brings them, the chart shows then, or replaces the one without
 * that series, if the pane is still there as the request left it
 * (`showAfterRetry`).
 *
 * The chart is a row of the catalog of the viewer, made in the client: it
 * leaves with the session. The chart it replaces leaves the catalog only
 * while the catalog holds that very row; a display set that another owner put
 * under its UID stays.
 *
 * @returns the chart display set, or undefined when none shows
 */
export function showSegmentationsChart({
  servicesManager,
  viewportId = SEGMENTATIONS_CHART_VIEWPORT_ID,
}: {
  servicesManager: AppTypes.ServicesManager;
  viewportId?: string;
}): Promise<AppTypes.DisplaySet | undefined> {
  return showChart({ servicesManager, viewportId });
}

/** One request for the chart; after a retry, with what the user was told of the images before it. */
async function showChart({
  servicesManager,
  viewportId,
  toldProblem,
}: {
  servicesManager: AppTypes.ServicesManager;
  viewportId: string;
  toldProblem?: string;
}): Promise<AppTypes.DisplaySet | undefined> {
  const { displaySetService, viewportGridService, uiNotificationService } =
    servicesManager.services;
  const session = chartSessionOf(displaySetService);
  const request = ++session.request;
  session.stopWaiting?.();
  const pane = readPane(servicesManager.services, viewportId);
  const volumes = [...groupBySeries(servicesManager).keys()]
    .map(getDynamicVolume)
    .filter((volume): volume is DynamicVolume => !!volume);
  const loading = volumes.filter(volume => getUnloadedDimensionGroups(volume).length > 0);
  if (loading.length) {
    if (!toldProblem) {
      uiNotificationService.show({
        title: '4D',
        message: 'The chart shows when the 4D series has loaded',
        type: 'info',
      });
    }
    await Promise.all(loading.map(volume => whenDynamicVolumeLoaded(volume)));
  }
  if (
    request !== session.request ||
    !viewportGridService.getState().viewports.has(viewportId) ||
    isPaneTaken(readPane(servicesManager.services, viewportId), pane)
  ) {
    return undefined;
  }
  const problem = volumes.map(describeMissingGroups).find(Boolean);
  if (problem && problem !== toldProblem) {
    uiNotificationService.show({ title: '4D', message: problem, type: 'error' });
  }
  const failed = volumes.filter(volume =>
    ['incomplete', 'loading'].includes(cornerstoneUtils.getVolumeLoadState(volume))
  );
  const waitForRetry = (shown: PaneContent | undefined) => {
    if (failed.length) {
      showAfterRetry({
        servicesManager,
        viewportId,
        pane: shown,
        volumes: failed,
        problem,
      });
    }
  };

  const { chart, leftOut } = makeChart(servicesManager);
  if (leftOut.length) {
    uiNotificationService.show({
      title: '4D',
      message: `Not in the chart: ${leftOut.join('; ')}`,
      type: 'warning',
    });
  }
  if (!chart) {
    waitForRetry(pane);
    return undefined;
  }
  displaySetService.addDisplaySets(chart);
  const result = await viewportGridService.open(viewportId, chart.displaySetInstanceUID);
  if (result.status !== 'opened') {
    removeChart(displaySetService, chart);
    return undefined;
  }
  // The session ended, or another owner removed the chart, while the pane took it.
  if (!holdsRow(displaySetService, chart)) {
    return undefined;
  }
  const previous = session.shown;
  if (previous && previous.request > request) {
    // A later request showed its chart first: the pane shows that one.
    removeChart(displaySetService, chart);
    return undefined;
  }
  session.shown = { chart, request };
  if (previous) {
    removeChart(displaySetService, previous.chart);
  }
  // A later request waits for itself.
  if (request === session.request) {
    waitForRetry({ source: chart.displaySetInstanceUID });
  }
  return chart;
}

/**
 * Ends the charts of a viewer at its mode exit: a chart request of that
 * viewer that waits for its 4D series to load, or for a retry of it, shows
 * nothing, and the chart it showed is forgotten. Its charts are rows of its
 * catalog: the display set service drops them with the session. The charts of
 * another viewer stay.
 */
export function cancelSegmentationsChart(servicesManager: AppTypes.ServicesManager): void {
  const session = chartSessionOf(servicesManager.services.displaySetService);
  session.request++;
  session.stopWaiting?.();
  session.shown = undefined;
}
