import {
  cache,
  Enums,
  eventTarget,
  getEnabledElements,
  imageLoader,
  utilities as csUtils,
} from '@cornerstonejs/core';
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
import { hasImagesOfEachGroup, hasSharedShapes } from './maskDimensionGroups';
import {
  awaitsDrawing,
  getOutdatedBidirectionals,
  getOutdatedMark,
  isKeptForReader,
  markOutdated,
  markUnsure,
  noteFoundAxes,
  settleMeasured,
  settleUnsure,
  type OutdatedMark,
  type SegmentShape,
} from './outdatedBidirectionals';
import { getShownDimensionGroup } from './shownDimensionGroup';
import { getVolumeLoadState, noteVolumeLoadEnded } from './volumeLoadState';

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
  /** While the job runs. An edit of one segment changes it, and the others go on. */
  run?: Run;
};

/** The segments of a job that runs. */
type Run = {
  /** Still to measure. */
  left: Set<number>;
  /** Those of them that were edited during the run. */
  edited: Set<number>;
  /** The one in the worker, until an edit of it makes the answer old. */
  current?: number;
  /** Measured, and not stored yet. */
  measured: Map<number, Measurement>;
};

/** The native statistics of a segment, and what they were measured in. */
type Measurement = {
  segmentIndex: number;
  /** Tells the segment from a later one with the same number. */
  segmentUID: string | undefined;
  /**
   * The dimension group that the pane showed when the worker call started,
   * which is when Cornerstone samples it. A cine can move the pane before the
   * worker answers: this stays the group of the result, and nobody asks the
   * pane again.
   */
  sampledGroup: number | undefined;
  /**
   * 'none' without a measurement: an image that it needs is missing, it failed, or the site turned
   * statistics off. The search for the bidirectional reads only the mask, so it does not need one.
   */
  stats: Statistics | 'none';
};

type Statistics = Awaited<
  ReturnType<AppTypes.Services['segmentationService']['computeSegmentStatistics']>
>;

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
 * that is still to run or to end, or not at all (a load ended without a frame
 * or an image), so that measuring would read missing values.
 */
type Readiness = 'ready' | 'waiting' | 'unavailable';

/** The images of a reloaded source, loading again for its statistics. */
type Reload = { state: 'loading' | 'loaded' | 'failed' };

const ALL = 'all' as const;

/** Image loads of a reloaded source that run at once. */
const RELOAD_CONCURRENCY = 4;

/** Results that a job stores before its last segment is measured. Each time, twice as many. */
const FIRST_ROUND = 16;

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
 * The shape of a segment as its statistics tell it. An edit that takes voxels from a segment, or
 * gives it some, changes their number. The centre tells those apart that do both.
 */
function shapeOf(stats: Statistics, group: number | undefined): SegmentShape | undefined {
  const voxels = stats?.count?.value;
  const center = stats?.center?.value;
  return typeof voxels === 'number'
    ? { voxels, group, ...(isPoint(center) && { center: [...center] }) }
    : undefined;
}

/** Whether two shapes differ, or undefined when they cannot be compared. */
function differs(before: SegmentShape | undefined, now: SegmentShape | undefined) {
  if (!before || !now || before.group !== now.group) {
    return undefined;
  }
  // The centre is a mean of positions, which a volume and its images can round differently.
  return (
    before.voxels !== now.voxels ||
    !!before.center?.some((value, axis) => Math.abs(value - (now.center?.[axis] ?? value)) > 1e-6)
  );
}

/**
 * Whether the reader or an import protects an annotation, by a lock of its own
 * or of its segment. Cornerstone refuses to remove it then, and tells the user.
 */
function isProtected(annotationUID: string): boolean {
  const live = cornerstoneTools.annotation.get(annotationUID);
  return !!live && (live.isLocked || live.isReadOnly);
}

/**
 * Removes measurements that Cornerstone made of a segment which is not there
 * any more. Nobody asked for it, so it never overrides a lock, and never tries
 * one: the refusal would show the user a warning.
 *
 * @returns those that stay, because they are protected
 */
function removeMeasurements(records: Annotation[]): Annotation[] {
  return records.filter(
    ({ annotationUID }) =>
      isProtected(annotationUID) ||
      !cornerstoneTools.annotation.state.removeAnnotation(annotationUID)
  );
}

/**
 * The bidirectional measurements that an empty segment leaves behind: those
 * drawn in the dimension group that was measured, and those of the other groups
 * too when one mask serves them all. A mask with images of its own for each
 * group can still have the segment there.
 */
function measurementsOfEmptySegment(
  mask: AppTypes.Segmentation.SegmentationData,
  segmentIndex: number,
  { imageIds }: Source,
  shownGroup: number | undefined
): Annotation[] {
  const records = getSegmentBidirectionalAnnotations(mask.segmentationId, segmentIndex);
  const inOtherGroup = ({ metadata }: Annotation) =>
    !!metadata.dimensionGroupNumber && metadata.dimensionGroupNumber !== shownGroup;
  if (!records.some(inOtherGroup)) {
    return records;
  }
  const { labelmaps, referencedImageIds } = mask.representationData.Labelmap;
  const references = Object.values(labelmaps ?? {}).flatMap(
    layer => layer?.referencedImageIds ?? []
  );
  const groups = new Set(
    (references.length ? references : (referencedImageIds ?? [])).map(imageId =>
      csUtils.getImageDimensionGroup(imageIds ?? [], imageId)
    )
  );
  return groups.size > 1 ? records.filter(record => !inOtherGroup(record)) : records;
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
 * source. The work is debounced and runs one segment at a time. An edit that
 * changes one segment takes back what was measured of it, and the job goes on
 * with the others; any other request drops all that is not stored yet.
 *
 * Statistics are stored in synchronous rounds. Each store changes the
 * segmentation, and Cornerstone then draws all its surfaces again: the changes
 * of one round share a frame. There is one round when all is measured, others
 * before it in a job of many segments, and one with each edited segment.
 *
 * Statistics are computed in a pane that shows the segmentation, the active
 * one first, so that a 4D series gets the statistics of the dimension group
 * on display when the measurement starts; the stored statistics say which
 * dimension group they describe, and a reload measures each segment in that
 * group again.
 *
 * Statistics are computed only from complete data. A streaming volume is
 * measured once it has every frame at full resolution, a 4D one once it has
 * those of the dimension group to measure. A reloaded source that is not a
 * volume in the cache has its images loaded again, here, since the statistics
 * read all of them. When a frame or an image fails, the segments that need it
 * have no statistics until it is in after all: nothing waits for data that
 * will not come, and no partial numbers show.
 *
 * A segment without voxels has no statistics, and loses its bidirectional
 * measurements. One that is locked stays until the lock goes.
 *
 * A labelmap on images that are measured one by one (a radiograph, an
 * ultrasound, a series that forms no volume) gets an area, in the unit and
 * with the calibration the ROI tools use, instead of Cornerstone's volume of
 * a nominal thickness.
 *
 * A segment with a bidirectional measurement gets it measured again
 * (`updateSegmentBidirectional`) once its shape changed, in place: no pane
 * moves. That search reads only the mask, so it also runs where the statistics
 * cannot. After an edit of several segments, which Cornerstone does not name,
 * the statistics tell the changed ones from the others, whose measurements
 * stay. Statistics are written to read-only imports too: they describe the
 * record, they do not change it.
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
  /** The segments of the measurements that only a lock keeps, by annotation. */
  const keptByLock = new Map<string, { segmentationId: string; segmentIndex: number }>();
  /** The shape of each segment as it is now, by segmentation. An edit removes it. */
  const shapes = new Map<string, Map<number, SegmentShape[]>>();
  /**
   * The marks of measurements that are still to be updated because no pane showed the mask
   * ('untried'), or none showed the measurement ('elsewhere'). A pane that does so later updates them.
   */
  const missed = new WeakMap<OutdatedMark, 'untried' | 'elsewhere'>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  /** Whether panes changed, since they rested, other than with the dimension group of a series. */
  let hasPaneChanged = false;
  let running: Promise<void> | undefined;
  let stopped = false;

  const liveViewport = (viewportId: string | undefined) =>
    (viewportId && cornerstoneViewportService?.getCornerstoneViewport(viewportId)) || undefined;

  const shownGroup = (
    viewportId: string | undefined,
    source: Pick<Source, 'displaySetId' | 'volumeId'>
  ): number | undefined => getShownDimensionGroup(liveViewport(viewportId), source);

  /** The panes that show a segmentation, the active one first. */
  const viewportsShowing = (segmentationId: string) => {
    const showing = segmentationService.getViewportIdsWithSegmentation(segmentationId);
    const active = viewportGridService.getActiveViewportId();
    return showing.includes(active) ? [active, ...showing.filter(id => id !== active)] : showing;
  };

  /** The pane to compute in: one showing the dimension group that changed, else the active one, else any. */
  const statisticsViewport = (
    segmentationId: string,
    source: Source,
    dimensionGroupNumber?: number
  ): string | undefined => {
    const ordered = viewportsShowing(segmentationId);
    if (dimensionGroupNumber) {
      const sameGroup = ordered.find(id => shownGroup(id, source) === dimensionGroupNumber);
      if (sameGroup) {
        return sameGroup;
      }
    }
    return ordered[0];
  };

  /**
   * Stores what was measured of a segment, beside what it holds by now, or
   * cleans up an empty one. Returns whether it has statistics.
   */
  const storeStatistics = (
    segmentationId: string,
    { segmentIndex, segmentUID, sampledGroup, stats }: Measurement & { stats: Statistics },
    readableText: Record<string, string>,
    source: Source
  ): boolean => {
    const segment = segmentationService.getSegmentation(segmentationId)?.segments[segmentIndex];
    if (!segment || segment.segmentUID !== segmentUID) {
      return false;
    }
    const cachedStats = segment.cachedStats as SegmentCachedStats | undefined;
    const isEmpty = stats?.count?.value === 0;
    if (!stats || isEmpty) {
      // No voxel to measure here. Without statistics at all, the mask has no images in the
      // sampled group, which says nothing of the segment. The frame that a video shows says
      // nothing of the other frames either.
      const stale =
        isEmpty && !source.video
          ? measurementsOfEmptySegment(
              segmentationService.getSegmentation(segmentationId),
              segmentIndex,
              source,
              sampledGroup
            )
          : [];
      const kept = removeMeasurements(stale).map(record => record.annotationUID);
      kept.forEach(uid => keptByLock.set(uid, { segmentationId, segmentIndex }));
      // The segment shows no measurement that went, nor one that only its lock keeps.
      const shown = cachedStats?.bidirectional?.annotationUID;
      const hidesShown =
        !!shown &&
        (kept.includes(shown) || !cornerstoneTools.annotation.state.getAnnotation(shown));
      if (cachedStats && ('namedStats' in cachedStats || hidesShown)) {
        const { namedStats: _named, dimensionGroupNumber: _group, ...rest } = cachedStats;
        segmentationService.setSegmentCachedStats(
          segmentationId,
          segmentIndex,
          (hidesShown && withoutBidirectionalStats(rest)) || rest
        );
      }
      return false;
    }
    let sized = stats;
    if (source.planar && !source.video) {
      // The calibration of now: one made since the worker started has superseded this job.
      const center = stats.center?.value;
      sized = withPlanarSize(
        stats,
        getSharedPixelArea(source.imageIds, isPoint(center) ? [center] : [])
      );
    }
    const next = withSegmentStatistics(cachedStats, sized, readableText, sampledGroup);
    if (next) {
      segmentationService.setSegmentCachedStats(segmentationId, segmentIndex, next);
    }
    return true;
  };

  const runBidirectionalUpdate = async (
    segmentationId: string,
    segmentIndex: number,
    viewportId: string
  ) => {
    try {
      const isStored = await commandsManager.runCommand('updateSegmentBidirectional', {
        segmentationId,
        segmentIndex,
        viewportId,
      });
      const mask = segmentationService.getSegmentation(segmentationId);
      if (isStored === false && mask && !stopped) {
        // Something else in the segmentation changed during the search, which dropped its result.
        queue(segmentationId, segmentIndex, shownGroup(viewportId, sourceOf(mask)), {
          keepsOthers: true,
        });
      }
    } catch (error) {
      console.warn(`Bidirectional of segment ${segmentIndex} of ${segmentationId} failed`, error);
    }
  };

  /** Whether a pane shows the series of a measurement, in the dimension group that it is of. */
  const showsMeasurement = (
    viewportId: string,
    { metadata: { displaySetId, dimensionGroupNumber } }: Annotation,
    source: Source
  ) => {
    const sets = displaySetId && liveViewport(viewportId)?.getDisplaySets?.();
    if (sets && !sets.some(set => set.displaySetId === displaySetId)) {
      return false;
    }
    const series =
      !displaySetId || displaySetId === source.displaySetId
        ? source
        : { displaySetId, volumeId: displaySetService.getDisplaySetByUID(displaySetId)?.volumeId };
    return shownGroup(viewportId, series) === dimensionGroupNumber;
  };

  /**
   * The pane to measure a bidirectional in, as the panes are now: one that shows it, else any that
   * shows a mask whose shape is the same in every group.
   */
  const viewportOf = (
    mask: AppTypes.Segmentation.SegmentationData,
    record: Annotation,
    source: Source
  ): string | undefined => {
    const showing = viewportsShowing(mask.segmentationId);
    return (
      showing.find(id => showsMeasurement(id, record, source)) ??
      (hasOneShape(mask) ? showing[0] : undefined)
    );
  };

  /**
   * Measures the bidirectionals of a segment again whose shape changed, or all of them after a
   * reload of the source, which can move the images. A protected one keeps its axes, and the user is
   * not warned of an update nobody asked for: it is only compared, once, as it can be right.
   */
  const updateBidirectionals = async (
    segmentationId: string,
    segmentIndex: number,
    { afterReload = false }: { afterReload?: boolean } = {}
  ) => {
    const isDue = (record: Annotation) => {
      const mark = getOutdatedMark(record);
      return isProtected(record.annotationUID)
        ? !!mark && !mark.compared && !awaitsDrawing(record)
        : mark
          ? !awaitsDrawing(record)
          : afterReload;
    };
    const mask = segmentationService.getSegmentation(segmentationId);
    const due = getSegmentBidirectionalAnnotations(segmentationId, segmentIndex).filter(isDue);
    // The command measures all outdated ones of a shape.
    if (!mask || !due.length || due.some(isKeptForReader)) {
      return;
    }
    const source = sourceOf(mask);
    const tried = new Set<string>();
    for (const record of due) {
      const viewportId = viewportOf(mask, record, source);
      // The search for another one can have updated it.
      if (viewportId && !tried.has(viewportId) && isDue(record)) {
        tried.add(viewportId);
        await runBidirectionalUpdate(segmentationId, segmentIndex, viewportId);
      }
      const mark = getOutdatedMark(record);
      if (mark && (!viewportId || !showsMeasurement(viewportId, record, source))) {
        missed.set(mark, viewportId ? 'elsewhere' : 'untried');
      }
    }
  };

  /**
   * Keeps the shape that was measured, and settles the measurements of the segment that an edit of
   * several segments left unsure: those of the same shape are right, whoever corrected or locked them.
   */
  const settleShape = (
    segmentationId: string,
    { segmentIndex, segmentUID, sampledGroup, stats }: Measurement,
    source: Source
  ) => {
    const mask = segmentationService.getSegmentation(segmentationId);
    // The frame that a video shows says nothing of the other frames.
    if (
      stats === 'none' ||
      source.video ||
      mask?.segments[segmentIndex]?.segmentUID !== segmentUID
    ) {
      return;
    }
    const now = shapeOf(stats, sampledGroup && !hasOneShape(mask) ? sampledGroup : undefined);
    if (!now) {
      return;
    }
    const known = shapes.get(segmentationId) ?? new Map<number, SegmentShape[]>();
    const others = (known.get(segmentIndex) ?? []).filter(({ group }) => group !== now.group);
    shapes.set(segmentationId, known.set(segmentIndex, [...others, now]));
    for (const record of getSegmentBidirectionalAnnotations(segmentationId, segmentIndex)) {
      const isChanged = differs(getOutdatedMark(record)?.unsure?.shape, now);
      if (isChanged !== undefined) {
        settleUnsure(record, isChanged);
      }
    }
  };

  /** Stores what a run has measured in one synchronous round, then updates the bidirectionals. */
  const storeRound = async (
    segmentationId: string,
    { measured, left }: Run,
    readableText: Record<string, string>,
    source: Source,
    isSuperseded: () => boolean,
    { afterReload }: Pending
  ) => {
    const updated: Measurement[] = [];
    // A store tells others, and they can edit a segment: that takes its result out of the round.
    for (const [segmentIndex, measurement] of measured) {
      if (isSuperseded()) {
        return;
      }
      measured.delete(segmentIndex);
      settleShape(segmentationId, measurement, source);
      const { stats } = measurement;
      if (
        stats === 'none' ||
        storeStatistics(segmentationId, { ...measurement, stats }, readableText, source)
      ) {
        updated.push(measurement);
      }
    }
    for (const { segmentIndex, stats } of updated) {
      if (isSuperseded()) {
        return;
      }
      // One that was edited since is updated with its next result.
      if (!left.has(segmentIndex)) {
        await updateBidirectionals(segmentationId, segmentIndex, {
          afterReload: afterReload && stats !== 'none',
        });
      }
    }
  };

  const flush = async () => {
    if (stopped) {
      pending.clear();
      return;
    }
    // The measurements of the reader are kept current all the same.
    const isOff = !!customizationService.getCustomization(
      'panelSegmentation.disableUpdateSegmentationStats'
    );
    for (const [segmentationId, job] of [...pending]) {
      if (pending.get(segmentationId) !== job) {
        continue;
      }
      const segmentation = segmentationService.getSegmentation(segmentationId);
      if (!segmentation) {
        pending.delete(segmentationId);
        continue;
      }
      const source = sourceOf(segmentation);
      const readableText =
        (customizationService.getCustomization('panelSegmentation.readableText') as Record<
          string,
          string
        >) ?? {};
      const run: Run = {
        left: new Set(
          job.segmentIndices === ALL ? segmentIndicesOf(segmentation) : job.segmentIndices
        ),
        edited: new Set(),
        measured: new Map(),
      };
      // A result does not say which frame of a video it is of: any edit measures all again.
      job.run = source.video ? undefined : run;
      const waiting = new Set<number>();
      let isUnavailable = false;
      let roundSize = FIRST_ROUND;
      /** The segment measured last, if it was its turn as an edited one. */
      let lastEdited: number | undefined;
      // A calibration, a reload, a removal or an edit of several segments can come at any time.
      const isSuperseded = () => pending.get(segmentationId) !== job;
      while (!isSuperseded()) {
        const left = [...run.left].filter(index => !waiting.has(index));
        const others = left.filter(index => !run.edited.has(index));
        const isFull = run.measured.size >= roundSize;
        if (run.measured.size && (isFull || !others.length || run.measured.has(lastEdited))) {
          if (isFull) {
            roundSize *= 2;
          }
          await storeRound(segmentationId, run, readableText, source, isSuperseded, job);
          continue;
        }
        // An edited segment goes first once its edit has rested, but only every second time:
        // edits that go on and on cannot hold up the others.
        const edited = timer ? undefined : left.find(index => run.edited.has(index));
        lastEdited = lastEdited === undefined || !others.length ? edited : undefined;
        const segmentIndex = lastEdited ?? others[0];
        if (segmentIndex === undefined) {
          break;
        }
        const viewportId = statisticsViewport(
          segmentationId,
          source,
          job.segmentGroups?.get(segmentIndex) ?? job.dimensionGroupNumber
        );
        const group = shownGroup(viewportId, source);
        const readiness = isOff ? 'off' : readinessOf(source, job, group);
        if (readiness === 'waiting') {
          waiting.add(segmentIndex);
          continue;
        }
        const sampled = {
          segmentIndex,
          segmentUID:
            segmentationService.getSegmentation(segmentationId)?.segments[segmentIndex]?.segmentUID,
          sampledGroup: group,
        };
        run.current = segmentIndex;
        let measurement: Measurement = { ...sampled, stats: 'none' };
        if (readiness === 'unavailable') {
          isUnavailable = true;
        } else if (readiness === 'ready') {
          try {
            const stats = await segmentationService.computeSegmentStatistics(
              segmentationId,
              segmentIndex,
              viewportId
            );
            measurement = { ...sampled, stats };
          } catch (error) {
            console.warn(
              `Statistics of segment ${segmentIndex} of ${segmentationId} failed`,
              error
            );
          }
        }
        if (run.current === segmentIndex) {
          run.left.delete(segmentIndex);
          run.edited.delete(segmentIndex);
          run.measured.set(segmentIndex, measurement);
        }
      }
      if (isUnavailable) {
        console.warn(
          `Segment statistics of ${segmentationId} are not computed: some of the data of its source did not load`
        );
      }
      if (isSuperseded()) {
        continue;
      }
      job.run = undefined;
      if (run.left.size) {
        // The rest is scheduled again by the load of the volume or of the reloaded images, or is
        // already, by an edit that has not rested yet.
        job.segmentIndices = run.left;
      } else {
        pending.delete(segmentationId);
      }
    }
  };

  const schedule = () => {
    if (timer || stopped) {
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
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
      keepsOthers = false,
    }: {
      afterReload?: boolean;
      segmentGroups?: Map<number, number>;
      /** Nothing changed for the other segments: a job that runs goes on with them. */
      keepsOthers?: boolean;
    } = {}
  ) => {
    const previous = pending.get(segmentationId);
    const run = keepsOthers ? previous?.run : undefined;
    // A new entry invalidates all that the job has measured, and its calculation in flight.
    const entry: Pending = run
      ? previous
      : { ...previous, run: undefined, segmentIndices: previous?.segmentIndices ?? new Set() };
    if (run) {
      run.measured.delete(segmentIndex);
      run.current = run.current === segmentIndex ? undefined : run.current;
      // Behind those whose edits rest longer.
      run.left.delete(segmentIndex);
      run.left.add(segmentIndex);
      run.edited.add(segmentIndex);
    }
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
   * is measured once it has every frame, or every frame of the dimension group
   * to measure. Cornerstone loads the images of a source that is no volume,
   * except after a reload: the reload evicted them all, so they load again
   * here (once for all the labelmaps of the source), and a failure ends the wait.
   */
  function readinessOf(source: Source, job: Pending, dimensionGroupNumber?: number): Readiness {
    const volume = source.volumeId ? cache.getVolume(source.volumeId) : undefined;
    if (volume) {
      const state = getVolumeLoadState(volume, dimensionGroupNumber);
      return state === 'complete' ? 'ready' : state === 'incomplete' ? 'unavailable' : 'waiting';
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

  /**
   * Whether a mask has the same shape in every dimension group: those of its own series, if that
   * is a 4D one, and those of any other series that is shown with it.
   */
  function hasOneShape(mask: AppTypes.Segmentation.SegmentationData) {
    const displaySetId = mask.source?.displaySetId;
    const displaySet = displaySetId
      ? displaySetService.getDisplaySetByUID(displaySetId)
      : undefined;
    return (
      !hasImagesOfEachGroup(mask.representationData.Labelmap?.referencedImageIds) &&
      (!displaySet?.isDynamicVolume || hasSharedShapes(mask, displaySet))
    );
  }

  /**
   * From now on the measurements of an edited shape are of the old one, whoever may edit them,
   * until one has the new axes or is found to have them already. An edit in one dimension group
   * is of the shape of that group alone, unless all of them share one. An edit that names no
   * segment leaves it open whether a shape changed: its next statistics tell.
   */
  function markMeasurements(
    mask: AppTypes.Segmentation.SegmentationData,
    segmentIndex: number | undefined,
    dimensionGroupNumber: number | undefined
  ) {
    const records = getSegmentBidirectionalAnnotations(mask.segmentationId, segmentIndex);
    const inGroup = records.filter(
      ({ metadata: { dimensionGroupNumber: group } }) =>
        !dimensionGroupNumber || !group || group === dimensionGroupNumber
    );
    const edited = inGroup.length < records.length && hasOneShape(mask) ? records : inGroup;
    const known = shapes.get(mask.segmentationId);
    if (segmentIndex) {
      markOutdated(edited);
    } else {
      markUnsure(edited, ({ metadata }) =>
        known
          ?.get(metadata.segmentIndex as number)
          ?.find(({ group }) => !group || group === metadata.dimensionGroupNumber)
      );
    }
    for (const index of segmentIndex ? [segmentIndex] : [...(known?.keys() ?? [])]) {
      known?.set(
        index,
        (known.get(index) ?? []).filter(
          ({ group }) => dimensionGroupNumber && group && group !== dimensionGroupNumber
        )
      );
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

  /** The jobs that wait for a volume look at it again. */
  function onVolumeProgress({ detail: { volumeId } }: CustomEvent<{ volumeId: string }>) {
    for (const segmentationId of pending.keys()) {
      const mask = segmentationService.getSegmentation(segmentationId);
      if (mask && sourceOf(mask).volumeId === volumeId) {
        schedule();
      }
    }
  }

  /**
   * A volume load that ended: with every frame, each labelmap on it is
   * measured; without some, a job that waits for them ends.
   */
  function onVolumeLoaded(event: CustomEvent<{ volumeId: string }>) {
    const { volumeId } = event.detail;
    const volume = cache.getVolume(volumeId);
    if (volume) {
      noteVolumeLoadEnded(volume);
    }
    if (!volume || getVolumeLoadState(volume) !== 'complete') {
      onVolumeProgress(event);
      return;
    }
    for (const mask of segmentationService.getSegmentations()) {
      if (mask.representationData.Labelmap && sourceOf(mask).volumeId === volumeId) {
        queue(mask.segmentationId);
      }
    }
  }

  /** The measurements of empty segments whose lock is gone: their segments are looked at again. */
  function onLocksChanged() {
    for (const [annotationUID, { segmentationId, segmentIndex }] of [...keptByLock]) {
      if (!isProtected(annotationUID)) {
        keptByLock.delete(annotationUID);
        if (cornerstoneTools.annotation.get(annotationUID)) {
          queue(segmentationId, segmentIndex, undefined, { keepsOthers: true });
        }
      }
    }
  }

  /**
   * Once panes rest, not for each group that a cine passes: updates the outdated measurements that
   * a pane shows only now, in their dimension group or at all. A mask on a 4D series is measured
   * again when that series changes its group. No event does that when a pane is pinned to a group
   * and changes it alone, nor for a mask on another series.
   */
  function onPanesChanged() {
    clearTimeout(restTimer);
    restTimer = setTimeout(() => {
      const isAnyGroupNew = hasPaneChanged;
      hasPaneChanged = false;
      const updates = new Map<string, () => Promise<void>>();
      for (const record of getOutdatedBidirectionals()) {
        const { segmentationId, segmentIndex, displaySetId, dimensionGroupNumber } =
          record.metadata;
        const mask = segmentationService.getSegmentation(segmentationId);
        const mark = getOutdatedMark(record);
        // A protected one is only compared, once, and with the shape of its own group. One of a
        // shared shape was compared in the group that showed.
        const isCompared =
          isProtected(record.annotationUID) &&
          missed.get(mark) !== 'untried' &&
          (mark.compared || (mask && hasOneShape(mask)));
        if (!mask || isCompared || isKeptForReader(record)) {
          continue;
        }
        const source = sourceOf(mask);
        const isOnSource = !displaySetId || displaySetId === source.displaySetId;
        const viewportId = viewportOf(mask, record, source);
        const isNew = dimensionGroupNumber
          ? isAnyGroupNew || !isOnSource
          : missed.get(mark) === 'elsewhere';
        if (
          viewportId &&
          (missed.get(mark) === 'untried' ||
            (isNew && showsMeasurement(viewportId, record, source)))
        ) {
          missed.delete(mark);
          updates.set([segmentationId, segmentIndex, viewportId].join(), () =>
            runBidirectionalUpdate(segmentationId, segmentIndex, viewportId)
          );
        }
      }
      updates.forEach(update => void update());
    }, debounceTime);
  }

  function onPaneGroupChanged({ detail }: CustomEvent<{ followsVolume: boolean }>) {
    hasPaneChanged ||= !detail.followsVolume;
    onPanesChanged();
  }

  function onPaneDataChanged() {
    hasPaneChanged = true;
    onPanesChanged();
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
  const {
    IMAGE_VOLUME_LOADING_COMPLETED,
    IMAGE_VOLUME_LOADING_CANCELLED,
    DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED,
    VIEWPORT_DIMENSION_GROUP_CHANGED,
  } = Enums.Events;
  const listeners = [
    [IMAGE_VOLUME_LOADING_COMPLETED, onVolumeLoaded],
    // A volume that left the cache is cancelled: Cornerstone then loads the images it measures.
    [IMAGE_VOLUME_LOADING_CANCELLED, onVolumeProgress],
    [DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED, onVolumeProgress],
    [cornerstoneTools.Enums.Events.ANNOTATION_LOCK_CHANGE, onLocksChanged],
    [VIEWPORT_DIMENSION_GROUP_CHANGED, onPaneGroupChanged],
  ] as Array<[string, EventListener]>;
  listeners.forEach(([name, listener]) => eventTarget.addEventListener(name, listener));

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
          // Another geometry of the images moves the centres.
          shapes.delete(mask.segmentationId);
          queue(mask.segmentationId, undefined, undefined, {
            afterReload: change === 'reload',
            segmentGroups,
          });
        }
      }
    ),
    segmentationService.subscribe(
      segmentationService.EVENTS.SEGMENTATION_REMOVED,
      ({ segmentationId }) => {
        pending.delete(segmentationId);
        shapes.delete(segmentationId);
      }
    ),
    cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
      onPaneDataChanged
    ),
    // The lock of a segment changes with its segmentation.
    segmentationService.subscribe(segmentationService.EVENTS.SEGMENTATION_MODIFIED, onLocksChanged),
    segmentationService.subscribe(
      segmentationService.EVENTS.SEGMENTATION_DATA_MODIFIED,
      ({
        segmentationId,
        segmentIndex,
        dimensionGroupNumber,
        voxelsUnchanged,
        dimensionGroupChanged,
      }) => {
        const mask = segmentationService.getSegmentation(segmentationId);
        if (mask && !voxelsUnchanged) {
          // Switching groups changes the displayed voxels but leaves the shape in each group intact.
          if (!dimensionGroupChanged) {
            markMeasurements(mask, segmentIndex, dimensionGroupNumber);
          }
          invalidateStatistics(mask, segmentIndex);
        }
        // Cornerstone names the segment when an edit of a labelmap changed no other one. It also
        // names one for contours, but a labelmap made from them is made again as a whole.
        const { Labelmap } = cornerstoneTools.Enums.SegmentationRepresentations;
        queue(segmentationId, segmentIndex, dimensionGroupNumber, {
          keepsOthers:
            !!segmentIndex && !voxelsUnchanged && mask?.sourceRepresentation === Labelmap,
        });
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
      listeners.forEach(([name, listener]) => eventTarget.removeEventListener(name, listener));
      stopListeningOnElements();
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      clearTimeout(restTimer);
      pending.clear();
      reloads.clear();
      keptByLock.clear();
      shapes.clear();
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
    settleMeasured(record);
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
  const onAdded = (evt: Event) => {
    const record = annotationOf(evt);
    if (segmentOf(record)) {
      noteFoundAxes(record);
    }
    sync(record);
  };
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
    [ANNOTATION_ADDED, onAdded],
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
 * Removes the bidirectional measurements that name a segment which is not in
 * their segmentation. Cornerstone takes the ones of a segment with it when it
 * is deleted, and brings them back with an undo; this is for a segment that
 * went, or never was, without a delete. A locked one stays until its lock goes.
 */
export function setupSegmentationModifiedHandler({
  segmentationService,
  displaySetService,
}: Pick<AppTypes.Services, 'segmentationService' | 'displaySetService'>): {
  unsubscribe: Unsubscribe;
} {
  const removeOrphans = (segmentationId: string) => {
    const segmentation = segmentationService.getSegmentation(segmentationId);
    if (!segmentation) {
      return;
    }
    const segmentIndices = segmentIndicesOf(segmentation);
    const kept = removeMeasurements(
      getSegmentBidirectionalAnnotations(segmentationId).filter(
        annotation => !segmentIndices.includes(annotation.metadata.segmentIndex as number)
      )
    );
    const displaySetId = segmentation.source?.displaySetId;
    if (
      kept.length &&
      displaySetId &&
      hasSharedShapes(segmentation, displaySetService.getDisplaySetByUID(displaySetId))
    ) {
      markOutdated(kept);
    }
  };
  const onUnlocked = ((event: CustomEvent<{ removed?: string[] }>) => {
    for (const annotationUID of event.detail.removed ?? []) {
      const target = segmentOf(cornerstoneTools.annotation.state.getAnnotation(annotationUID));
      if (target) {
        removeOrphans(target.segmentationId);
      }
    }
  }) as EventListener;
  const { ANNOTATION_LOCK_CHANGE } = cornerstoneTools.Enums.Events;
  eventTarget.addEventListener(ANNOTATION_LOCK_CHANGE, onUnlocked);
  const subscription = segmentationService.subscribe(
    segmentationService.EVENTS.SEGMENTATION_MODIFIED,
    ({ segmentationId }) => removeOrphans(segmentationId)
  );
  return {
    unsubscribe: () => {
      eventTarget.removeEventListener(ANNOTATION_LOCK_CHANGE, onUnlocked);
      subscription.unsubscribe();
    },
  };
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
