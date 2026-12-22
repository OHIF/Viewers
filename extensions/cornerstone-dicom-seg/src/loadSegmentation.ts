import {
  derivedDisplaySets,
  DicomMetadataStore,
  classes,
  getDisplaySetDataSource,
  log,
} from '@ohif/core';
import { cache, imageLoader, metaData } from '@cornerstonejs/core';
import { display as cstDisplay } from '@cornerstonejs/tools';
import { adaptersSEG } from '@cornerstonejs/adapters';

import { dicomlabToRGB } from './utils/dicomlabToRGB';
import { getSegmentationParserType, LABELMAP_SEG_SOP_CLASS_UID } from './utils/segmentationConfig';
import { hasPerFrameFunctionalGroups } from './utils/hasPerFrameFunctionalGroups';
import {
  getFrameIndexFromImageId,
  isLocalSchemeImageId,
  stripFrameFromImageId,
} from './utils/segLocalImageIds';
import {
  createLabelLookup,
  indexSegments,
  getFrameSegmentNumber,
  planSegmentLabels,
  relabelFrame,
  relabelSegMetadata,
} from './utils/segmentNumbers';
import {
  isAutomatic,
  readSegmentAttributes,
  SEG_SEGMENT_ATTRIBUTES,
  SEG_SEGMENT_VOXELS,
} from './utils/segmentAttributes';
import { createVoxelDigests, type VoxelDigests } from './utils/segmentVoxelDigest';
import { getLayerFrames, type ExportCache } from './utils/labelmapExport';

const { createLabelmapsFromSegImageIds } = adaptersSEG.Cornerstone3D.Segmentation;

/** The labelmap frames as an export reads them. */
const imageCache: ExportCache = {
  getImage: imageId => cache.getImage(imageId),
  getVolume: () => undefined,
};

const SEG_LOAD_LOG_PREFIX = '[SEG load]';

/** SEG frames fetched and decoded at the same time. */
const SEG_FRAME_DECODE_CONCURRENCY = 16;

/** Geometry tolerance of the frame to source image match, in mm. */
const TOLERANCE = 0.001;

type Instance = Record<string, unknown>;

type DataSource = {
  getImageIdsForInstance?: (args: { instance: unknown; frame?: number }) => unknown;
  getConfig?: () => Record<string, unknown> | undefined;
  retrieve?: {
    prefetchInstanceFrames?: (args: {
      instance: unknown;
      imageId: string;
    }) => { done?: Promise<boolean>; cancel?: () => void } | undefined;
  };
};

type LabelMapImage = { imageId: string; referencedImageId?: string };

/** What the adapter gives for one read, its segments under their labels. */
type SegReadResult = {
  labelMapImages: LabelMapImage[][] | LabelMapImage[];
  centroids?: Map<number, unknown>;
  overlappingSegments?: boolean;
};

/** One read: the label of each segment number it read, and what it gave. */
type SegRead = { labels: Map<number, number>; result: SegReadResult };

type SegmentInfo = Instance & { rgba?: number[]; RecommendedDisplayCIELabValue?: number[] };

export type LoadContext = {
  servicesManager: AppTypes.ServicesManager;
  extensionManager: AppTypes.ExtensionManager;
};

/**
 * Whether this display set loaded its SEG, and it is still in the
 * segmentation state. What another row under the same UID loaded is not its.
 */
export function isSegmentationImported(
  segmentationService: AppTypes.SegmentationService,
  displaySet: AppTypes.DisplaySet
): boolean {
  return segmentationService.isImportedBy(displaySet.displaySetInstanceUID, displaySet);
}

/**
 * The `release` of a SEG display set: closes the SEG that this row loaded,
 * with its frames, unless it has unsaved changes. The SEG of another row under
 * the same UID, or a row that never loaded, changes nothing.
 */
export function releaseSegmentation(
  segmentationService: AppTypes.SegmentationService,
  displaySet: AppTypes.DisplaySet
): void {
  segmentationService.releaseImport(displaySet.displaySetInstanceUID, displaySet);
}

/**
 * Loads the SEG of a display set into the segmentation state, as a read-only
 * segmentation whose id and collection are the display set UID.
 *
 * - Idempotent: a SEG that this display set loaded already is kept, with the
 *   edits made to it since. Once it is removed, the next call reads the file.
 * - Retryable: a failure leaves no state behind, so the next call starts again.
 * - Safe across sessions: it goes on only while `signal` is not aborted (the
 *   caller gave up) and the catalog holds this display set under its UID. A
 *   display set that is removed or replaced, or whose session ends, ends its
 *   load with an `AbortError`: nothing is added and the decoded frames are
 *   released. So does a load that the catalog did not start, which has no
 *   signal from it, and one that starts after the display set left.
 * - Owned by the row: the segmentation is this display set's import, which
 *   its `release` closes (see `releaseSegmentation`). It refuses the UID while
 *   the SEG that another row loaded under it is still in the segmentation state.
 *
 * The SEG is decoded over the images of the one display set that holds the
 * SOP instances it references (see `derivedDisplaySets.requireOneReferencedDisplaySet`), so a
 * split series and a multi-frame source use the exact referenced frames.
 *
 * Every declared segment keeps its SegmentNumber, sparse or above 255, and
 * the DICOM attributes of its SegmentSequence item (`readSegmentAttributes`).
 * The 6.0 adapter writes 8-bit frames, so the segments are read under labels
 * of at most 255, in reads of at most 255 segments, and the segmentation
 * binds each number to its layer and label (see `planSegmentLabels`). Frames
 * and voxel values of segments that the SEG does not declare are not loaded.
 */
export async function loadSegmentation(
  displaySet: AppTypes.DisplaySet,
  { servicesManager, extensionManager }: LoadContext,
  { signal, onProgress }: AppTypes.DisplaySetLoadOptions = {}
): Promise<void> {
  const { segmentationService, displaySetService, uiNotificationService, customizationService } =
    servicesManager.services;
  const segmentationId = displaySet.displaySetInstanceUID;
  if (isSegmentationImported(segmentationService, displaySet)) {
    return;
  }
  const throwIfStale = () => {
    derivedDisplaySets.requireCurrentDisplaySet(displaySetService, displaySet, signal);
  };
  throwIfStale();

  const instance = displaySet.instance as Instance;
  if (!instance) {
    throw new Error(`The SEG display set ${segmentationId} has no instance`);
  }
  const what = `The SEG "${displaySet.SeriesDescription || instance.SOPInstanceUID}"`;

  const resolution = derivedDisplaySets.resolveReferencedDisplaySets(
    displaySet,
    derivedDisplaySets.getImageDerivedReferences(instance),
    displaySetService.getActiveDisplaySets()
  );
  const referencedDisplaySet = derivedDisplaySets.requireOneReferencedDisplaySet(resolution, what);
  const referencedImageIds = referencedDisplaySet.imageIds;
  if (!referencedImageIds?.length) {
    throw new Error(`${what} references a display set that has no images`);
  }

  const parserType = getSegmentationParserType(
    instance.SOPClassUID as string,
    customizationService
  );
  // As the adapter decides: the voxel values of a LABELMAP SEG are segment
  // numbers; a frame of any other SEG holds one segment.
  const isLabelmapSeg =
    parserType === 'labelmap' ||
    instance.SOPClassUID === LABELMAP_SEG_SOP_CLASS_UID ||
    instance.SegmentationType === 'LABELMAP';
  const { segmentNumbers, items, zeroIndex, padding, background } = indexSegments(
    instance,
    isLabelmapSeg,
    what
  );
  const reads = planSegmentLabels(segmentNumbers, { contiguous: !isLabelmapSeg });

  // Each read allocates at least one 8-bit frame for every referenced image.
  const minimumBytes =
    reads.length * referencedImageIds.length * Number(instance.Rows) * Number(instance.Columns);
  if (reads.length > 1 && minimumBytes > 0 && !cache.isCacheable(minimumBytes)) {
    throw new Error(what + ' needs more labelmap memory than the image cache can provide.');
  }

  if (resolution.missing.length) {
    const message =
      `${resolution.missing.length} of the images that ${what} references are not in the ` +
      'viewer; their frames are not shown.';
    console.warn(SEG_LOAD_LOG_PREFIX, message, resolution.missing);
    uiNotificationService?.show({ title: 'DICOM SEG import', message, type: 'warning' });
  }

  const dataSource = getDataSource(extensionManager, displaySet, instance);
  const segImageId = getSegImageId(instance, dataSource);
  if (!segImageId) {
    throw new Error(`${what} has no image id in its data source`);
  }
  const frameImageIds = resolveFrameImageIds(segImageId, instance, dataSource);
  const segImageIdForMetadata = isLocalSchemeImageId(segImageId)
    ? stripFrameFromImageId(segImageId)
    : segImageId;
  ensureInstanceMetadata(segImageIdForMetadata, instance);
  frameImageIds.forEach(imageId => ensureInstanceMetadata(imageId, instance));

  log.debug(SEG_LOAD_LOG_PREFIX, 'Loading SEG pixel data', {
    SOPInstanceUID: instance.SOPInstanceUID,
    referencedDisplaySetInstanceUID: referencedDisplaySet.displaySetInstanceUID,
    referencedImageCount: referencedImageIds.length,
    frameCount: frameImageIds.length,
    reads: reads.length,
  });

  const declared = new Set(segmentNumbers);
  const undeclaredValues = new Set<number>();
  let undeclaredFrames = 0;
  let total = frameImageIds.length;
  let decoded = 0;
  const report = (fraction: number) => {
    try {
      onProgress?.({ loaded: decoded, total, fraction });
    } catch (error) {
      console.warn(SEG_LOAD_LOG_PREFIX, 'A progress callback failed', error);
    }
  };

  /** Reads the segments of `labels` into labelmap frames, under their labels. */
  const read = (labels: Map<number, number>, first: boolean): Promise<SegReadResult> => {
    const lookup = isLabelmapSeg ? createLabelLookup(segmentNumbers, labels, padding) : undefined;
    let emptyFrame: Uint8Array | undefined;
    const decodeImageData = async (frameImageId: string, frameNumber: number) => {
      throwIfStale();
      if (!isLabelmapSeg) {
        const number = getFrameSegmentNumber(instance, frameNumber - 1);
        if (!labels.has(number)) {
          // A segment of another read, or one the SEG does not declare: not
          // fetched. The adapter only reads the frames it is given.
          if (first && !declared.has(number)) {
            undeclaredFrames += 1;
          }
          if (!emptyFrame) {
            // One frame for all: the adapter only reads it.
            emptyFrame = new Uint8Array(Number(instance.Rows) * Number(instance.Columns));
          }
          return emptyFrame;
        }
      }
      const image = await imageLoader.loadImage(frameImageId);
      throwIfStale();
      const pixelData = image?.getPixelData?.();
      decoded += 1;
      report(0.9 * (decoded / Math.max(total, 1)));
      return lookup && pixelData
        ? relabelFrame(pixelData, lookup, first ? undeclaredValues : undefined)
        : pixelData;
    };
    return createLabelmapsFromSegImageIds(referencedImageIds, segImageIdForMetadata, metaData, {
      multiframe: relabelSegMetadata(instance, labels),
      tolerance: TOLERANCE,
      parserType,
      frameImageIds,
      concurrency: SEG_FRAME_DECODE_CONCURRENCY,
      decodeImageData,
    }) as Promise<SegReadResult>;
  };

  const results: SegRead[] = [];
  const prefetch = await prefetchPart10({
    instance,
    imageId: segImageIdForMetadata,
    dataSource,
    customizationService,
    signal,
  });
  try {
    if (!hasPerFrameFunctionalGroups(instance)) {
      throw new Error(
        `${what} has no PerFrameFunctionalGroupsSequence in its metadata, and the Part 10 ` +
          'fetch did not supply it (loadMultiframeAsPart10: false or a failed fetch).'
      );
    }
    // A LABELMAP frame is read once by each read; a frame of another SEG is
    // fetched by the read of its segment only.
    total = isLabelmapSeg
      ? frameImageIds.length * reads.length
      : frameImageIds.filter((_, index) => declared.has(getFrameSegmentNumber(instance, index)))
          .length;
    for (let index = 0; index < reads.length; index++) {
      throwIfStale();
      const labels = reads[index];
      results.push({ labels, result: await read(labels, index === 0) });
    }
  } catch (error) {
    segmentationService.releaseUnclaimedLabelmapImages(
      results.flatMap(({ result }) => labelMapImageIdsOf(groupsOf(result)))
    );
    throw error;
  } finally {
    prefetch?.cancel?.();
  }

  const { groups, segmentNumberOfLabel, centroids, overlapping } = combineReads(results, zeroIndex);
  const labelMapImageIds = labelMapImageIdsOf(groups);
  try {
    // Nothing waits from here until the SEG is added.
    throwIfStale();
    warnUndeclared(what, undeclaredFrames, undeclaredValues, uiNotificationService);
    const voxels = digestAutomaticSegments(items, groups, segmentNumberOfLabel, referencedImageIds);
    const segMetadata = {
      data: getSegmentsInfo(items, voxels),
      ...(background
        ? {
            cachedStats: {
              segBackground: {
                ...readSegmentAttributes(background),
                ...(background.SegmentLabel ? { SegmentLabel: background.SegmentLabel } : {}),
              },
            },
          }
        : {}),
    };
    applySegmentColors(segMetadata.data, uiNotificationService);
    if (isSegmentationImported(segmentationService, displaySet)) {
      // Loaded by another path while this one decoded.
      segmentationService.releaseUnclaimedLabelmapImages(labelMapImageIds);
      return;
    }
    const importInput: Record<string, unknown> = {
      displaySetInstanceUID: segmentationId,
      dataSourceName: displaySet.dataSourceName,
      StudyInstanceUID: displaySet.StudyInstanceUID,
      SeriesInstanceUID: displaySet.SeriesInstanceUID,
      SOPInstanceUID: displaySet.SOPInstanceUID,
      SeriesDescription: displaySet.SeriesDescription,
      SeriesNumber: displaySet.SeriesNumber,
      SeriesDate: displaySet.SeriesDate,
      Modality: 'SEG',
      FrameOfReferenceUID: displaySet.FrameOfReferenceUID,
      predecessorImageId: displaySet.predecessorImageId,
      instance,
      referencedDisplaySetInstanceUID: referencedDisplaySet.displaySetInstanceUID,
      referencedImageIds,
      labelMapImages: groups,
      segmentNumberOfLabel,
      segMetadata,
      centroids,
      overlappingSegments: overlapping,
    };
    await segmentationService.createSegmentationForSEGDisplaySet(importInput, {
      segmentationId,
      collectionId: segmentationId,
      readOnly: true,
      owner: displaySet,
    });
    throwIfStale();
    (displaySet as { firstSegmentedSliceImageId?: string }).firstSegmentedSliceImageId =
      (importInput.firstSegmentedSliceImageId as string | null) ?? undefined;
  } catch (error) {
    segmentationService.releaseUnclaimedLabelmapImages(labelMapImageIds);
    throw error;
  }
  report(1);
}

/** The groups of labelmap frames of a read: one, or one per overlap group. */
function groupsOf(result: SegReadResult | undefined): LabelMapImage[][] {
  const images = result?.labelMapImages ?? [];
  return (Array.isArray(images[0]) ? images : [images]) as LabelMapImage[][];
}

function labelMapImageIdsOf(groups: LabelMapImage[][]): string[] {
  return groups
    .flat()
    .map(image => image?.imageId)
    .filter((imageId): imageId is string => !!imageId);
}

/**
 * The groups of all reads, each with the segment number of each of its
 * labels, and the centroids by segment number.
 */
function combineReads(reads: SegRead[], zeroIndex: number) {
  const groups: LabelMapImage[][] = [];
  const segmentNumberOfLabel: Record<number, number>[] = [];
  const centroids = new Map<number, unknown>();
  let overlapping = false;
  for (const { labels, result } of reads) {
    const numbers: Record<number, number> = {};
    labels.forEach((label, number) => {
      numbers[label] = number || zeroIndex;
    });
    for (const group of groupsOf(result)) {
      groups.push(group);
      segmentNumberOfLabel.push(numbers);
    }
    overlapping ||= !!result.overlappingSegments;
    result.centroids?.forEach((centroid, label) => {
      if (numbers[label]) {
        centroids.set(numbers[label], centroid);
      }
    });
  }
  return {
    groups,
    segmentNumberOfLabel,
    centroids,
    overlapping: overlapping || groups.length > 1,
  };
}

/**
 * The SegmentSequence items by segment number, each a copy that keeps its
 * DICOM attributes for the segment loaded from it, and for an AUTOMATIC
 * segment the digest of the voxels it is loaded with.
 */
function getSegmentsInfo(items: Map<number, Instance>, voxels?: VoxelDigests): SegmentInfo[] {
  const data: SegmentInfo[] = [];
  items.forEach((item, number) => {
    const digest = voxels?.get(number);
    data[number] = {
      ...item,
      SegmentNumber: number,
      cachedStats: {
        [SEG_SEGMENT_ATTRIBUTES]: readSegmentAttributes(item),
        ...(digest ? { [SEG_SEGMENT_VOXELS]: digest } : {}),
      },
    };
  });
  return data;
}

/**
 * The digest of the voxels of each segment that the SEG declares AUTOMATIC,
 * as they are read. An export writes such a segment as SEMIAUTOMATIC once its
 * voxels have changed. Each frame is taken with its source image as the
 * export takes it (`getLayerFrames`).
 */
function digestAutomaticSegments(
  items: Map<number, Instance>,
  groups: LabelMapImage[][],
  segmentNumberOfLabel: Record<number, number>[],
  referencedImageIds: string[]
): VoxelDigests | undefined {
  const automatic = [...items].filter(([, item]) => isAutomatic(item)).map(([number]) => number);
  if (!automatic.length) {
    return undefined;
  }
  const digests = createVoxelDigests(automatic);
  groups.forEach((images, index) => {
    const numbers = segmentNumberOfLabel[index];
    const layer = {
      labelmapId: String(index),
      storageKind: 'stack' as const,
      imageIds: images.map(image => image.imageId),
      referencedImageIds,
    };
    for (const frame of getLayerFrames(layer, { referencedImageIds }, imageCache)) {
      const pixelData = imageCache.getImage(frame.imageId)?.getPixelData();
      if (pixelData && frame.referencedImageId) {
        digests.addFrame(frame.referencedImageId, pixelData, label => numbers[label]);
      }
    }
  });
  return digests;
}

function warnUndeclared(
  what: string,
  undeclaredFrames: number,
  undeclaredValues: Set<number>,
  uiNotificationService
) {
  if (!undeclaredFrames && !undeclaredValues.size) {
    return;
  }
  const message = undeclaredFrames
    ? `${what} has ${undeclaredFrames} frames of segments it does not declare; they are not shown.`
    : `${what} has voxel values that no segment declares (${[...undeclaredValues]
        .slice(0, 10)
        .join(', ')}); those voxels are not shown.`;
  console.warn(SEG_LOAD_LOG_PREFIX, message);
  uiNotificationService?.show({ title: 'DICOM SEG import', message, type: 'warning' });
}

/** The stored segment colors, or a color of the default table for a segment with none. */
function applySegmentColors(segmentsInfo: SegmentInfo[], uiNotificationService) {
  let usedRecommendedDisplayCIELabValue = true;
  segmentsInfo.forEach((data, segmentNumber) => {
    if (segmentNumber === 0 || !data) {
      return;
    }
    if (data.RecommendedDisplayCIELabValue) {
      data.rgba = dicomlabToRGB(data.RecommendedDisplayCIELabValue);
    } else {
      usedRecommendedDisplayCIELabValue = false;
      data.rgba = cstDisplay.defaultSegmentColor(segmentNumber);
    }
  });
  if (!usedRecommendedDisplayCIELabValue) {
    uiNotificationService?.show({
      title: 'DICOM SEG import',
      message:
        'RecommendedDisplayCIELabValue not found for one or more segments. The default color was used instead.',
      type: 'warning',
      duration: 5000,
    });
  }
}

/**
 * Fetches the whole SEG as one Part 10 object and registers its frames, so the
 * per-frame loads are served locally instead of one request per frame. On by
 * default; off with `loadMultiframeAsPart10: false` in the data source or the
 * `cornerstone.segmentation.loadMultiframeAsPart10` customization. It also
 * supplies a `PerFrameFunctionalGroupsSequence` that the JSON metadata lacks.
 */
async function prefetchPart10({
  instance,
  imageId,
  dataSource,
  customizationService,
  signal,
}: {
  instance: Instance;
  imageId: string;
  dataSource: DataSource;
  customizationService: AppTypes.CustomizationService;
  signal?: AbortSignal;
}) {
  const loadMultiframeAsPart10 =
    (dataSource?.getConfig?.()?.loadMultiframeAsPart10 as boolean | undefined) ??
    (customizationService?.getCustomization?.('cornerstone.segmentation.loadMultiframeAsPart10') as
      | boolean
      | undefined) ??
    true;
  const hasPerFrame = hasPerFrameFunctionalGroups(instance);
  if (!loadMultiframeAsPart10 && hasPerFrame) {
    return undefined;
  }
  const prefetch = dataSource?.retrieve?.prefetchInstanceFrames?.({ instance, imageId });
  try {
    const prefetched = prefetch?.done
      ? await derivedDisplaySets.raceAbort(prefetch.done, signal)
      : false;
    if (!hasPerFrame && prefetched) {
      const part10 = metaData.get('naturalized', imageId) as Instance | undefined;
      if (part10?.PerFrameFunctionalGroupsSequence) {
        instance.PerFrameFunctionalGroupsSequence = part10.PerFrameFunctionalGroupsSequence;
        // Rebuild the cached frame views (dcmjs frameDataset) with the new items.
        delete instance._frameDatasets;
      }
    }
  } catch (error) {
    prefetch?.cancel?.();
    if (signal?.aborted) {
      throw signal.reason ?? derivedDisplaySets.createAbortError();
    }
    // A failed prefetch falls back to one request per frame.
    console.warn(SEG_LOAD_LOG_PREFIX, 'The Part 10 prefetch of the SEG failed', error);
    return undefined;
  }
  derivedDisplaySets.throwIfAborted(signal);
  return prefetch;
}

/** The data source of the SEG: the local files for a local SEG, else its own. */
function getDataSource(
  extensionManager: AppTypes.ExtensionManager,
  displaySet: AppTypes.DisplaySet,
  instance: Instance
): DataSource {
  const stored = getStoredInstance(instance);
  const url = (stored?.url ?? instance.url) as string | undefined;
  if (url && isLocalSchemeImageId(url)) {
    const [local] = extensionManager.getDataSources('dicomlocal') ?? [];
    if (local) {
      return local as DataSource;
    }
  }
  return getDisplaySetDataSource(displaySet, extensionManager) as DataSource;
}

function getStoredInstance(instance: Instance): Instance | undefined {
  const { StudyInstanceUID, SeriesInstanceUID } = instance as Record<string, string>;
  const SOPInstanceUID = (instance.SOPInstanceUID || instance.SopInstanceUID) as string;
  if (!StudyInstanceUID || !SeriesInstanceUID || !SOPInstanceUID) {
    return undefined;
  }
  return DicomMetadataStore.getInstance(StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID);
}

const firstImageId = (imageId: unknown): string | undefined =>
  (Array.isArray(imageId) ? imageId[0] : imageId) as string | undefined;

function getNumberOfFrames(instance: Instance): number {
  const fromTag = Number(instance.NumberOfFrames);
  if (fromTag > 0) {
    return fromTag;
  }
  const perFrame = instance.PerFrameFunctionalGroupsSequence;
  return Array.isArray(perFrame) && perFrame.length ? perFrame.length : 1;
}

function getSegImageId(instance: Instance, dataSource: DataSource): string | undefined {
  const frame = getNumberOfFrames(instance) > 1 ? 1 : undefined;
  return firstImageId(dataSource?.getImageIdsForInstance?.({ instance, frame }));
}

/**
 * One image id per SEG frame: the WADO-RS `/frames/N` resources, else what
 * the data source gives for each frame.
 */
export function resolveFrameImageIds(
  segImageId: string,
  instance: Instance,
  dataSource: DataSource
): string[] {
  const numberOfFrames = getNumberOfFrames(instance);
  if (numberOfFrames <= 1) {
    return [segImageId];
  }
  const frameMatch = segImageId.match(/(.*\/frames\/)(\d+)(.*)$/);
  if (frameMatch) {
    const [, prefix, , suffix = ''] = frameMatch;
    return Array.from({ length: numberOfFrames }, (_, i) => `${prefix}${i + 1}${suffix}`);
  }
  const frameImageIds: string[] = [];
  for (let frame = 1; frame <= numberOfFrames; frame++) {
    const imageId = firstImageId(dataSource?.getImageIdsForInstance?.({ instance, frame }));
    if (imageId) {
      frameImageIds.push(imageId);
    }
  }
  return frameImageIds.length ? frameImageIds : [segImageId];
}

/** Makes `metaData.get('instance', imageId)` answer for the SEG image ids. */
function ensureInstanceMetadata(imageId: string | undefined, instance: Instance): void {
  if (!imageId) {
    return;
  }
  const { StudyInstanceUID, SeriesInstanceUID } = instance as Record<string, string>;
  const SOPInstanceUID = (instance.SOPInstanceUID || instance.SopInstanceUID) as string;
  if (!StudyInstanceUID || !SeriesInstanceUID || !SOPInstanceUID) {
    return;
  }
  classes.MetadataProvider.addImageIdToUIDs(imageId, {
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID,
    frameNumber: getFrameIndexFromImageId(imageId),
  });
  if (metaData.get('instance', imageId)) {
    return;
  }
  classes.MetadataProvider.addCustomMetadata(
    imageId,
    'instance',
    getStoredInstance(instance) || instance
  );
}
