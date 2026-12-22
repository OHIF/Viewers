import {
  cache,
  Enums,
  eventTarget,
  getEnabledElements,
  imageLoader,
  utilities as csUtils,
} from '@cornerstonejs/core';
import type { Types as csTypes } from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  getBidirectionalMeasurement,
  getSegmentBidirectionalAnnotations,
  getSharedPixelArea,
  withBidirectionalStats,
  withPlanarSize,
  withSegmentStatistics,
  withoutBidirectionalStats,
  type SegmentCachedStats,
} from './updateSegmentationStats';

type Unsubscribe = () => void;
type Annotation = cornerstoneTools.Types.Annotation;

type StatisticsServices = Pick<
  AppTypes.Services,
  | 'displaySetService'
  | 'segmentationService'
  | 'customizationService'
  | 'viewportGridService'
  | 'cornerstoneViewportService'
>;

type Pending = {
  segmentIndices: Set<number> | 'all';
  /** The dimension group of a 4D series that an edit of no one segment changed. */
  dimensionGroupNumber?: number;
  /**
   * The dimension group to measure a segment in: the one an edit of it
   * changed, or the one its previous statistics described.
   */
  segmentGroups?: Map<number, number>;
  /** The source loads again after a metadata change: measure once it is in. */
  afterReload?: boolean;
};

/** The source display set of a labelmap, as the statistics read it. */
type Source = {
  displaySetId?: string;
  volumeId?: string;
  imageIds?: string[];
  /**
   * Cornerstone measures the images one by one, not as the slices of a
   * volume: the size of a segment is an area, and a calibration of an image
   * changes it.
   */
  planar: boolean;
  /** A video: Cornerstone measures the frame a video viewport shows, never images in the cache. */
  video: boolean;
};

/**
 * Whether the data of a source is in for its statistics: now, after a load
 * that is still running, or not in this load at all (a frame or an image
 * failed), so that measuring would read missing values.
 */
type Readiness = 'ready' | 'waiting' | 'unavailable';

/** The images of a reloaded source, loading again for its statistics. */
type Reload = { state: 'loading' | 'loaded' | 'failed' };

const ALL = 'all' as const;

/** Image loads of a reloaded source that run at once. */
const RELOAD_CONCURRENCY = 4;

function segmentIndicesOf(segmentation: AppTypes.Segmentation.SegmentationData): number[] {
  return Object.keys(segmentation.segments)
    .map(Number)
    .filter(index => index > 0);
}

/**
 * Whether Cornerstone measures a display set image by image: one image, or
 * images that form no volume grid (`utilities.isRegularVolumeGrid`, the test
 * its statistics use). A volume keeps the spacing of its grid: a user
 * calibration of one of its images does not change it.
 */
function isPlanar(displaySet: AppTypes.DisplaySet | undefined): boolean {
  const imageIds = displaySet?.imageIds;
  if (!imageIds?.length || displaySet.isDynamicVolume) {
    return false;
  }
  return (
    imageIds.length === 1 ||
    (!displaySet.isReconstructable && !csUtils.isRegularVolumeGrid(imageIds))
  );
}

function isPoint(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

/**
 * Whether the voxels of a volume are all in at full resolution: complete,
 * still loading (or stopped, to load later), or finished without some of
 * them, which waiting does not bring back.
 */
function volumeReadiness(volume: csTypes.IImageVolume): Readiness {
  const status = volume.loadStatus;
  if (!status) {
    return 'ready';
  }
  if (!status.loaded || status.cancelled) {
    return 'waiting';
  }
  // Cornerstone finishes a streaming load even if some frames failed.
  const complete = volume.imageIds.every(
    (_, index) => volume.getImageQuality(index) === Enums.ImageQualityStatus.FULL_RESOLUTION
  );
  return complete ? 'ready' : 'unavailable';
}

/**
 * Loads images, a few at a time, as the stack prefetch does: an image that is
 * loading or loaded already is not fetched again. Resolves to whether all of
 * them are in; it stops at the first failure, or when `wanted` turns false.
 */
async function loadImages(imageIds: readonly string[], wanted: () => boolean): Promise<boolean> {
  let next = 0;
  let loaded = true;
  const load = (imageId: string) =>
    Promise.resolve()
      .then(() => imageLoader.loadAndCacheImage(imageId))
      .then(
        () => true,
        () => false
      );
  const worker = async () => {
    while (loaded && next < imageIds.length && wanted()) {
      if (!(await load(imageIds[next++]))) {
        loaded = false;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(RELOAD_CONCURRENCY, imageIds.length) }, worker));
  return loaded && wanted();
}

/**
 * Listens to events of the elements of the viewports: those enabled now and
 * later, until they are disabled. Cornerstone tells some events, such as a
 * calibration or the drawing of annotations, only on the element.
 */
function listenOnViewportElements(listeners: Array<[string, EventListener]>): Unsubscribe {
  const elements = new Set<EventTarget>();
  const add = (element?: EventTarget) => {
    if (element && !elements.has(element)) {
      listeners.forEach(([name, listener]) => element.addEventListener(name, listener));
      elements.add(element);
    }
  };
  const remove = (element?: EventTarget) => {
    if (element && elements.delete(element)) {
      listeners.forEach(([name, listener]) => element.removeEventListener(name, listener));
    }
  };
  const elementOf = (evt: Event) => (evt as CustomEvent<{ element?: EventTarget }>).detail?.element;
  const onEnabled = (evt: Event) => add(elementOf(evt));
  const onDisabled = (evt: Event) => remove(elementOf(evt));

  const { ELEMENT_ENABLED, ELEMENT_DISABLED } = Enums.Events;
  eventTarget.addEventListener(ELEMENT_ENABLED, onEnabled);
  eventTarget.addEventListener(ELEMENT_DISABLED, onDisabled);
  for (const enabled of getEnabledElements() ?? []) {
    add(enabled?.viewport?.element);
  }
  return () => {
    eventTarget.removeEventListener(ELEMENT_ENABLED, onEnabled);
    eventTarget.removeEventListener(ELEMENT_DISABLED, onDisabled);
    [...elements].forEach(remove);
  };
}

/**
 * Keeps the statistics of each segment current with Cornerstone's native
 * per-segment statistics (`segmentation.get(id).segment(index).computeStatistics`):
 * after an edit, for the segments it changed, once for every segment of a
 * labelmap when it is added (an import, a copy), after a calibration of an
 * image the labelmap is drawn on, and after a metadata change reloads its
 * source. The work is debounced and runs one segment at a time; a newer
 * request for a labelmap drops a result still in flight.
 *
 * Statistics are computed in a pane that shows the segmentation, the active
 * one first, so that a 4D series gets the statistics of the dimension group
 * on display; the stored statistics say which dimension group they describe,
 * and a reload measures each segment in that group again.
 *
 * Statistics are computed only from complete data. A streaming volume is
 * measured once it has every frame at full resolution. A reloaded source
 * that is not a volume in the cache has its images loaded again, here, since
 * the statistics read all of them. When a frame or an image fails, the
 * labelmap has no statistics until its data is all in again: nothing waits
 * for data that will not come, and no partial numbers show.
 *
 * A labelmap on images that are measured one by one (a radiograph, an
 * ultrasound, a series that forms no volume) gets an area, in the unit and
 * with the calibration the ROI tools use, instead of Cornerstone's volume of
 * a nominal thickness.
 *
 * A segment with a bidirectional measurement gets it measured again
 * (`updateSegmentBidirectional`), in place: no pane moves. Statistics are
 * written to read-only imports too: they describe the record, they do not
 * change it.
 */
export function setupSegmentStatisticsHandler(
  services: StatisticsServices,
  commandsManager: AppTypes.CommandsManager,
  { debounceTime = 1000 }: { debounceTime?: number } = {}
): { unsubscribe: Unsubscribe } {
  const {
    displaySetService,
    segmentationService,
    customizationService,
    viewportGridService,
    cornerstoneViewportService,
  } = services;
  const pending = new Map<string, Pending>();
  /** The reloaded sources, by display set: their images load again for the statistics. */
  const reloads = new Map<string, Reload>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;

  const shownGroup = (viewportId: string | undefined): number | undefined => {
    const viewport = viewportId
      ? cornerstoneViewportService?.getCornerstoneViewport(viewportId)
      : undefined;
    try {
      return viewport?.getViewReference?.()?.dimensionGroupNumber;
    } catch {
      return undefined;
    }
  };

  /** The pane to compute in: one showing the dimension group that changed, else the active one, else any. */
  const statisticsViewport = (segmentationId: string, dimensionGroupNumber?: number) => {
    const showing = segmentationService.getViewportIdsWithSegmentation(segmentationId);
    if (!showing.length) {
      return undefined;
    }
    const active = viewportGridService.getActiveViewportId();
    const ordered = showing.includes(active)
      ? [active, ...showing.filter(id => id !== active)]
      : showing;
    if (dimensionGroupNumber) {
      const sameGroup = ordered.find(id => shownGroup(id) === dimensionGroupNumber);
      if (sameGroup) {
        return sameGroup;
      }
    }
    return ordered[0];
  };

  const updateSegment = async (
    segmentationId: string,
    segmentIndex: number,
    viewportId: string | undefined,
    readableText: Record<string, string>,
    job: Pending,
    source: Source
  ) => {
    let stats: Awaited<ReturnType<typeof segmentationService.computeSegmentStatistics>>;
    try {
      stats = await segmentationService.computeSegmentStatistics(
        segmentationId,
        segmentIndex,
        viewportId
      );
    } catch (error) {
      console.warn(`Statistics of segment ${segmentIndex} of ${segmentationId} failed`, error);
      return;
    }
    // An edit, a calibration, a reload or a removal can supersede the worker while it runs.
    if (pending.get(segmentationId) !== job) {
      return;
    }
    const segment = segmentationService.getSegmentation(segmentationId)?.segments[segmentIndex];
    if (!segment) {
      return;
    }
    const cachedStats = segment.cachedStats as SegmentCachedStats | undefined;
    if (!stats) {
      // The segment is empty: its statistics and its bidirectional measurements go.
      for (const record of getSegmentBidirectionalAnnotations(segmentationId, segmentIndex)) {
        cornerstoneTools.annotation.state.removeAnnotation(record.annotationUID);
      }
      if (cachedStats && ('namedStats' in cachedStats || 'bidirectional' in cachedStats)) {
        const {
          namedStats: _named,
          dimensionGroupNumber: _group,
          bidirectional: _bidirectional,
          ...rest
        } = cachedStats;
        segmentationService.setSegmentCachedStats(segmentationId, segmentIndex, rest);
      }
      return;
    }
    if (source.planar && !source.video) {
      // The calibration of now: one made while the worker ran has superseded this job.
      const center = stats.center?.value;
      stats = withPlanarSize(
        stats,
        getSharedPixelArea(source.imageIds, isPoint(center) ? [center] : [])
      );
    }
    const next = withSegmentStatistics(cachedStats, stats, readableText, shownGroup(viewportId));
    if (next) {
      segmentationService.setSegmentCachedStats(segmentationId, segmentIndex, next);
    }
    if (viewportId && getSegmentBidirectionalAnnotations(segmentationId, segmentIndex).length) {
      try {
        await commandsManager.runCommand('updateSegmentBidirectional', {
          segmentationId,
          segmentIndex,
          viewportId,
        });
      } catch (error) {
        console.warn(`Bidirectional of segment ${segmentIndex} of ${segmentationId} failed`, error);
      }
    }
  };

  const flush = async () => {
    timer = undefined;
    if (
      stopped ||
      customizationService.getCustomization('panelSegmentation.disableUpdateSegmentationStats')
    ) {
      pending.clear();
      return;
    }
    for (const [segmentationId, job] of [...pending]) {
      if (pending.get(segmentationId) !== job) {
        continue;
      }
      const { segmentIndices, dimensionGroupNumber, segmentGroups } = job;
      const segmentation = segmentationService.getSegmentation(segmentationId);
      if (!segmentation) {
        pending.delete(segmentationId);
        continue;
      }
      const source = sourceOf(segmentation);
      const readiness = readinessOf(source, job);
      if (readiness === 'waiting') {
        // The load of the volume, or of the reloaded images, schedules the job again.
        continue;
      }
      if (readiness === 'unavailable') {
        pending.delete(segmentationId);
        console.warn(
          `Segment statistics of ${segmentationId} are not computed: some of the data of its source did not load`
        );
        continue;
      }
      const readableText =
        (customizationService.getCustomization('panelSegmentation.readableText') as Record<
          string,
          string
        >) ?? {};
      const indices = segmentIndices === ALL ? segmentIndicesOf(segmentation) : [...segmentIndices];
      for (const segmentIndex of indices) {
        if (pending.get(segmentationId) !== job) {
          break;
        }
        const viewportId = statisticsViewport(
          segmentationId,
          segmentGroups?.get(segmentIndex) ?? dimensionGroupNumber
        );
        await updateSegment(segmentationId, segmentIndex, viewportId, readableText, job, source);
      }
      if (pending.get(segmentationId) === job) {
        pending.delete(segmentationId);
      }
    }
  };

  const schedule = () => {
    if (timer || stopped) {
      return;
    }
    timer = setTimeout(() => {
      // One run at a time; edits during a run wait for the next one.
      running = (running ?? Promise.resolve()).then(flush).catch(error => {
        console.warn('Updating segment statistics failed', error);
      });
    }, debounceTime);
  };

  const queue = (
    segmentationId: string,
    segmentIndex?: number,
    dimensionGroupNumber?: number,
    {
      afterReload = false,
      segmentGroups,
    }: { afterReload?: boolean; segmentGroups?: Map<number, number> } = {}
  ) => {
    // A new entry also invalidates a calculation already in flight; the one in flight keeps its
    // own fields.
    const previous = pending.get(segmentationId);
    const entry: Pending = { ...previous, segmentIndices: previous?.segmentIndices ?? new Set() };
    if (!segmentIndex) {
      entry.segmentIndices = ALL;
    } else if (entry.segmentIndices !== ALL) {
      entry.segmentIndices = new Set(entry.segmentIndices).add(segmentIndex);
    }
    if (dimensionGroupNumber && segmentIndex) {
      entry.segmentGroups = new Map(entry.segmentGroups).set(segmentIndex, dimensionGroupNumber);
    } else if (dimensionGroupNumber) {
      // An edit of every segment in one dimension group.
      entry.dimensionGroupNumber = dimensionGroupNumber;
      entry.segmentGroups = undefined;
    }
    if (segmentGroups?.size) {
      // The groups of newer edits stay.
      entry.segmentGroups = new Map([...segmentGroups, ...(entry.segmentGroups ?? [])]);
    }
    // Until a reloaded source is in again, an edit waits for it as well.
    entry.afterReload = afterReload || entry.afterReload;
    pending.set(segmentationId, entry);
    schedule();
  };

  function sourceOf(segmentation: AppTypes.Segmentation.SegmentationData): Source {
    const displaySetId = segmentation.source?.displaySetId;
    const displaySet = displaySetId
      ? displaySetService.getDisplaySetByUID(displaySetId)
      : undefined;
    return {
      displaySetId,
      volumeId: displaySet?.volumeId,
      imageIds: displaySet?.imageIds,
      planar: isPlanar(displaySet),
      video: displaySet?.viewportType === Enums.ViewportType.VIDEO,
    };
  }

  /**
   * Whether a source is in for the statistics of a job. A volume in the cache
   * is measured once it has every frame. Images are read from the cache as
   * they are, except after a reload: the reload evicted them, so they load
   * again here (once for all the labelmaps of the source), and a failure ends
   * the wait.
   */
  function readinessOf(source: Source, job: Pending): Readiness {
    const volume = source.volumeId ? cache.getVolume(source.volumeId) : undefined;
    if (volume) {
      return volumeReadiness(volume);
    }
    const { displaySetId, imageIds, video } = source;
    if (!job.afterReload || video || !displaySetId || !imageIds?.length) {
      return 'ready';
    }
    let reload = reloads.get(displaySetId);
    if (!reload) {
      const started: Reload = { state: 'loading' };
      reload = started;
      reloads.set(displaySetId, started);
      const current = () => !stopped && reloads.get(displaySetId) === started;
      void loadImages(imageIds, current).then(loaded => {
        if (current()) {
          started.state = loaded ? 'loaded' : 'failed';
          schedule();
        }
      });
    }
    return reload.state === 'loaded'
      ? 'ready'
      : reload.state === 'failed'
        ? 'unavailable'
        : 'waiting';
  }

  // A new pixel calibration or mask edit makes the previous numbers unsafe
  // to display or export. Preserve bidirectionals and extension-specific data.
  function invalidateStatistics(
    mask: AppTypes.Segmentation.SegmentationData,
    segmentIndex?: number
  ) {
    for (const index of segmentIndex ? [segmentIndex] : segmentIndicesOf(mask)) {
      const stats = mask.segments[index]?.cachedStats;
      if (stats && 'namedStats' in stats) {
        const { namedStats: _named, dimensionGroupNumber: _group, ...rest } = stats;
        segmentationService.setSegmentCachedStats(mask.segmentationId, index, rest);
      }
    }
  }

  /** The dimension group that the statistics of each segment describe. */
  function describedGroups(mask: AppTypes.Segmentation.SegmentationData) {
    const groups = new Map<number, number>();
    for (const index of segmentIndicesOf(mask)) {
      const group = (mask.segments[index]?.cachedStats as SegmentCachedStats | undefined)
        ?.dimensionGroupNumber;
      if (group) {
        groups.set(index, group);
      }
    }
    return groups;
  }

  /**
   * A volume load that finished: with every frame, each labelmap on it is
   * measured; without some, a job that waits for it ends.
   */
  function onVolumeLoaded({ detail: { volumeId } }: CustomEvent<{ volumeId: string }>) {
    const volume = cache.getVolume(volumeId);
    const readiness = volume ? volumeReadiness(volume) : 'waiting';
    if (readiness === 'waiting') {
      return;
    }
    for (const mask of segmentationService.getSegmentations()) {
      if (!mask.representationData.Labelmap || sourceOf(mask).volumeId !== volumeId) {
        continue;
      }
      if (readiness === 'ready') {
        queue(mask.segmentationId);
      } else if (pending.has(mask.segmentationId)) {
        schedule();
      }
    }
  }

  /**
   * A calibration of an image changes the size of the segments of the labelmaps drawn on it
   * as planes. A volume keeps the spacing of its grid, so its statistics stay, and labelmaps on
   * other display sets (a PET of the same study) are not touched.
   */
  function onImageSpacingCalibrated(evt: Event) {
    const imageId = (evt as CustomEvent<{ imageId?: string }>).detail?.imageId;
    if (!imageId) {
      return;
    }
    // The calibration provider keys a calibration by the URI of the image.
    const uri = csUtils.imageIdToURI(imageId);
    for (const mask of segmentationService.getSegmentations()) {
      if (!mask.representationData?.Labelmap) {
        continue;
      }
      const { planar, imageIds } = sourceOf(mask);
      if (
        !planar ||
        !imageIds.some(
          candidate => candidate === imageId || csUtils.imageIdToURI(candidate) === uri
        )
      ) {
        continue;
      }
      invalidateStatistics(mask);
      queue(mask.segmentationId);
    }
  }

  // Cornerstone tells a calibration to the viewports that show the image, on their elements.
  const stopListeningOnElements = listenOnViewportElements([
    [Enums.Events.IMAGE_SPACING_CALIBRATED, onImageSpacingCalibrated],
  ]);
  const { IMAGE_VOLUME_LOADING_COMPLETED } = Enums.Events;
  eventTarget.addEventListener(IMAGE_VOLUME_LOADING_COMPLETED, onVolumeLoaded);

  const subscriptions = [
    displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SET_UPDATED,
      ({ displaySetInstanceUID, change }: AppTypes.DisplaySetUpdate) => {
        if (change === 'metadata') {
          return;
        }
        // The images loaded for an earlier reload are of the old data.
        reloads.delete(displaySetInstanceUID);
        for (const mask of segmentationService.getSegmentations()) {
          if (
            !mask.representationData.Labelmap ||
            mask.source?.displaySetId !== displaySetInstanceUID
          ) {
            continue;
          }
          // Keep each segment's dimension group. Only a source reload needs
          // to wait for fresh images. Discard any result still in flight.
          const segmentGroups = describedGroups(mask);
          invalidateStatistics(mask);
          queue(mask.segmentationId, undefined, undefined, {
            afterReload: change === 'reload',
            segmentGroups,
          });
        }
      }
    ),
    segmentationService.subscribe(
      segmentationService.EVENTS.SEGMENTATION_REMOVED,
      ({ segmentationId }) => pending.delete(segmentationId)
    ),
    segmentationService.subscribe(
      segmentationService.EVENTS.SEGMENTATION_DATA_MODIFIED,
      ({ segmentationId, segmentIndex, dimensionGroupNumber, voxelsUnchanged }) => {
        const mask = segmentationService.getSegmentation(segmentationId);
        if (mask && !voxelsUnchanged) {
          invalidateStatistics(mask, segmentIndex);
        }
        queue(segmentationId, segmentIndex, dimensionGroupNumber);
      }
    ),
    segmentationService.subscribe(
      segmentationService.EVENTS.SEGMENTATION_ADDED,
      ({ segmentationId }) => {
        const segmentation = segmentationService.getSegmentation(segmentationId);
        if (segmentation?.representationData?.Labelmap) {
          queue(segmentationId);
        }
      }
    ),
  ];

  return {
    unsubscribe: () => {
      stopped = true;
      eventTarget.removeEventListener(IMAGE_VOLUME_LOADING_COMPLETED, onVolumeLoaded);
      stopListeningOnElements();
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending.clear();
      reloads.clear();
      subscriptions.forEach(subscription => subscription.unsubscribe());
    },
  };
}

/** The segment of a segment bidirectional annotation. */
function segmentOf(record: Annotation | undefined) {
  const { toolName, segmentationId, segmentIndex } = (record?.metadata ?? {}) as Record<
    string,
    unknown
  >;
  return record?.annotationUID &&
    toolName === cornerstoneTools.SegmentBidirectionalTool.toolName &&
    typeof segmentationId === 'string' &&
    typeof segmentIndex === 'number'
    ? { segmentationId, segmentIndex }
    : undefined;
}

/**
 * Keeps the bidirectional of each segment in its statistics as its
 * annotation measures it now: in the unit of the calibration of its image,
 * and with the handles as they are. Cornerstone measures an annotation when a
 * pane draws it; until a pane has measured its current handles (a new
 * annotation, new axes, a new calibration of its image), the segment shows no
 * bidirectional values rather than old ones. When a segment has more than
 * one, the last one measured shows. A segment loses it with its annotation.
 */
export function setupSegmentBidirectionalHandler({
  segmentationService,
  viewportGridService,
  cornerstoneViewportService,
}: Pick<
  AppTypes.Services,
  'segmentationService' | 'viewportGridService' | 'cornerstoneViewportService'
>): { unsubscribe: Unsubscribe } {
  /** The annotations whose current handles no pane has measured yet. */
  const awaiting = new Set<string>();

  const activeViewport = () => {
    const viewportId = viewportGridService.getActiveViewportId();
    const viewport = viewportId
      ? cornerstoneViewportService?.getCornerstoneViewport(viewportId)
      : undefined;
    return viewport && !viewport.isDestroyed ? viewport : undefined;
  };

  /** The segment of an annotation, with its stored statistics. */
  const segmentWith = (record: Annotation | undefined) => {
    const target = segmentOf(record);
    const segment = target
      ? segmentationService.getSegmentation(target.segmentationId)?.segments[target.segmentIndex]
      : undefined;
    return segment
      ? { ...target, cachedStats: segment.cachedStats as SegmentCachedStats | undefined }
      : undefined;
  };

  /** Takes an annotation's values out of its segment, when the segment shows them. */
  const hideValues = (record: Annotation) => {
    const segment = segmentWith(record);
    if (segment?.cachedStats?.bidirectional?.annotationUID === record.annotationUID) {
      segmentationService.setSegmentCachedStats(
        segment.segmentationId,
        segment.segmentIndex,
        withoutBidirectionalStats(segment.cachedStats)
      );
    }
  };

  /** Shows the current measurement of an annotation in its segment, or no values without one. */
  const sync = (record: Annotation | undefined) => {
    const segment = segmentWith(record);
    if (!segment) {
      if (record?.annotationUID) {
        awaiting.delete(record.annotationUID);
      }
      return;
    }
    const { annotationUID } = record;
    const measurement = getBidirectionalMeasurement(annotationUID, activeViewport());
    if (!measurement) {
      awaiting.add(annotationUID);
      hideValues(record);
      return;
    }
    awaiting.delete(annotationUID);
    const shown = segment.cachedStats?.bidirectional;
    if (
      shown?.annotationUID === annotationUID &&
      shown.unit === measurement.unit &&
      shown.value?.maxMajor === measurement.length &&
      shown.value?.maxMinor === measurement.width
    ) {
      return;
    }
    const next = withBidirectionalStats(segment.cachedStats, annotationUID, measurement);
    if (next) {
      segmentationService.setSegmentCachedStats(segment.segmentationId, segment.segmentIndex, next);
    }
  };

  const annotationOf = (evt: Event) =>
    (evt as CustomEvent<{ annotation?: Annotation }>).detail?.annotation;
  const onChanged = (evt: Event) => sync(annotationOf(evt));
  const onAddedMany = (evt: Event) =>
    (evt as CustomEvent<{ annotations?: Annotation[] }>).detail?.annotations?.forEach(sync);
  const onRemoved = (evt: Event) => {
    const record = annotationOf(evt);
    if (segmentOf(record)) {
      awaiting.delete(record.annotationUID);
      hideValues(record);
    }
  };
  /** A pane drew annotations: it measured those it shows. */
  const onRendered = () => {
    for (const annotationUID of [...awaiting]) {
      const record = cornerstoneTools.annotation.state.getAnnotation(annotationUID);
      if (record) {
        sync(record);
      } else {
        awaiting.delete(annotationUID);
      }
    }
  };
  /** The measurements of the annotations of a calibrated image are of the old calibration. */
  const onCalibrated = (evt: Event) => {
    const imageId = (evt as CustomEvent<{ imageId?: string }>).detail?.imageId;
    const uri = imageId && csUtils.imageIdToURI(imageId);
    if (!uri) {
      return;
    }
    for (const record of cornerstoneTools.annotation.state.getAllAnnotations()) {
      const referencedImageId = record.metadata?.referencedImageId;
      if (
        segmentOf(record) &&
        referencedImageId &&
        csUtils.imageIdToURI(referencedImageId) === uri
      ) {
        awaiting.add(record.annotationUID);
        hideValues(record);
      }
    }
  };

  const {
    ANNOTATION_ADDED,
    ANNOTATIONS_ADDED,
    ANNOTATION_MODIFIED,
    ANNOTATION_REMOVED,
    ANNOTATION_RENDERED,
  } = cornerstoneTools.Enums.Events;
  const listeners: Array<[string, EventListener]> = [
    [ANNOTATION_ADDED, onChanged],
    [ANNOTATIONS_ADDED, onAddedMany],
    [ANNOTATION_MODIFIED, onChanged],
    [ANNOTATION_REMOVED, onRemoved],
  ];
  listeners.forEach(([name, listener]) => eventTarget.addEventListener(name, listener));
  const stopListeningOnElements = listenOnViewportElements([
    [ANNOTATION_RENDERED, onRendered],
    [Enums.Events.IMAGE_SPACING_CALIBRATED, onCalibrated],
  ]);

  return {
    unsubscribe: () => {
      listeners.forEach(([name, listener]) => eventTarget.removeEventListener(name, listener));
      stopListeningOnElements();
      awaiting.clear();
    },
  };
}

/**
 * Removes the bidirectional measurement of a segment that no longer exists,
 * after a segment is deleted.
 */
export function setupSegmentationModifiedHandler({
  segmentationService,
}: Pick<AppTypes.Services, 'segmentationService'>): { unsubscribe: Unsubscribe } {
  return segmentationService.subscribe(
    segmentationService.EVENTS.SEGMENTATION_MODIFIED,
    ({ segmentationId }) => {
      const segmentation = segmentationService.getSegmentation(segmentationId);
      if (!segmentation) {
        return;
      }
      const segmentIndices = segmentIndicesOf(segmentation);
      const orphans = getSegmentBidirectionalAnnotations(segmentationId).filter(
        annotation => !segmentIndices.includes(annotation.metadata.segmentIndex as number)
      );
      for (const annotation of orphans) {
        cornerstoneTools.annotation.state.removeAnnotation(annotation.annotationUID);
      }
    }
  );
}

/**
 * The segmentation handlers of a mode: segment statistics, the bidirectional
 * measurements they show, and the cleanup of bidirectional measurements. Call
 * on mode entry; call the unsubscriptions on mode exit.
 */
export function setUpSegmentationEventHandlers({
  servicesManager,
  commandsManager,
}: {
  servicesManager: AppTypes.ServicesManager;
  commandsManager: AppTypes.CommandsManager;
}): { unsubscriptions: Unsubscribe[] } {
  const { services } = servicesManager;
  const statistics = setupSegmentStatisticsHandler(services, commandsManager);
  const measurements = setupSegmentBidirectionalHandler(services);
  const orphans = setupSegmentationModifiedHandler(services);
  return {
    unsubscriptions: [statistics.unsubscribe, measurements.unsubscribe, orphans.unsubscribe],
  };
}
