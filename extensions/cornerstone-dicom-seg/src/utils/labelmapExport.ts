import type { Types as cstTypes } from '@cornerstonejs/tools';
import {
  getExportedLabelValues,
  getExportLabelToSegmentIndex,
  type LabelToSegmentIndex,
} from './labelmapLayerSegmentIndices';
import {
  asEditedSegment,
  getLoadedVoxels,
  readSegmentAttributes,
  withSegmentAttributes,
} from './segmentAttributes';
import { createVoxelDigests } from './segmentVoxelDigest';

/** SegmentNumber is a US: a DICOM SEG cannot number a segment above this. */
export const MAX_DICOM_SEGMENT_NUMBER = 65535;

/** The Dimension Index Pointer of Referenced Segment Number (0062,000B). */
const REFERENCED_SEGMENT_NUMBER_TAG = 0x0062000b;

type Item = Record<string, unknown>;

/** A naturalized sequence: an array, one item, or absent. */
const asItems = (value: unknown): Item[] =>
  value == null ? [] : ((Array.isArray(value) ? value : [value]) as Item[]);

type LabelmapData = cstTypes.LabelmapSegmentationData;
type LabelmapLayer = NonNullable<LabelmapData['labelmaps']>[string];

/** The parts of a cached image that the export reads. */
export type ExportImage = {
  imageId?: string;
  referencedImageId?: string;
  rows?: number;
  columns?: number;
  getPixelData: () => ArrayLike<number>;
};

export type ExportVolume = { imageIds?: string[]; referencedImageIds?: string[] };

export type ExportCache = {
  getImage: (imageId: string) => ExportImage | undefined;
  getVolume: (volumeId: string) => ExportVolume | undefined;
};

/** One frame of a labelmap layer and the source image it was drawn on. */
export type ExportFrame = { imageId: string; referencedImageId?: string };

/** A labelmap layer with its frames and the segment of each label value. */
export type ExportLayer = {
  labelmapId: string;
  frames: ExportFrame[];
  labelToSegmentIndex: LabelToSegmentIndex;
};

/** The labelmap3D of one layer, as the SEG adapter reads it. */
export type Labelmap3D = {
  segmentsOnLabelmap: number[];
  metadata: unknown[];
  labelmaps2D: {
    segmentsOnLabelmap: number[];
    pixelData: ArrayLike<number>;
    rows: number;
    columns: number;
  }[];
  labelToSegmentIndex?: LabelToSegmentIndex;
};

export type LabelmapExport = {
  /** The source images of the exported frames, in the order of `labelmaps2D`. */
  referencedImageIds: string[];
  /** One labelmap3D for each layer that holds a segment. */
  labelmaps3D: Labelmap3D[];
  /** The indices of `referencedImageIds` whose frames hold a segment. */
  nonEmptyFrameIndices: number[];
  /** The largest segment index that a voxel holds. */
  maxSegmentIndex: number;
  /** True when one voxel holds a segment in more than one layer. */
  layersOverlap: boolean;
  /** Label values that are in the voxels of a layer and bound to no segment. */
  unboundLabels: Map<string, number[]>;
};

/**
 * The layers of a labelmap: its `labelmaps`, or the single layer of the older
 * shape (`imageIds` or `volumeId` on the labelmap itself).
 */
function getLayers(labelmap: LabelmapData): LabelmapLayer[] {
  const layers = labelmap.labelmaps ? Object.values(labelmap.labelmaps) : [];
  if (layers.length) {
    return layers;
  }
  return [
    {
      labelmapId: labelmap.primaryLabelmapId ?? 'primary',
      storageKind: labelmap.imageIds?.length ? 'stack' : 'volume',
      imageIds: labelmap.imageIds,
      volumeId: labelmap.volumeId,
      referencedImageIds: labelmap.referencedImageIds,
    },
  ];
}

/**
 * The segment of each label value of each layer. The bindings decide: a
 * segment is stored in one layer under one label value. A segment with no
 * binding is in the primary layer under its own index, as Cornerstone binds
 * it. A label value that no segment is bound to belongs to no segment.
 */
export function getLayerLabelMaps(
  labelmap: LabelmapData,
  segments: Record<number, unknown>,
  layers = getLayers(labelmap)
): Map<string, LabelToSegmentIndex> {
  const maps = new Map<string, LabelToSegmentIndex>(layers.map(layer => [layer.labelmapId, {}]));
  const primaryId =
    labelmap.primaryLabelmapId && maps.has(labelmap.primaryLabelmapId)
      ? labelmap.primaryLabelmapId
      : layers[0]?.labelmapId;
  const bound = new Set<number>();
  for (const [key, binding] of Object.entries(labelmap.segmentBindings ?? {})) {
    const segmentIndex = Number(key);
    const map = maps.get(binding?.labelmapId);
    if (!segments[segmentIndex] || !map || !(binding.labelValue > 0)) {
      continue;
    }
    map[binding.labelValue] = segmentIndex;
    bound.add(segmentIndex);
  }
  const primary = maps.get(primaryId);
  for (const key of Object.keys(segments)) {
    const segmentIndex = Number(key);
    if (!segmentIndex || !segments[segmentIndex] || bound.has(segmentIndex) || !primary) {
      continue;
    }
    if (primary[segmentIndex] === undefined) {
      primary[segmentIndex] = segmentIndex;
    }
  }
  return maps;
}

/**
 * The frames of a layer, each with the source image it was drawn on: the
 * `referencedImageId` of the frame image, else the referenced image of the
 * layer at the same index. A layer kept as a volume gives the frames of the
 * volume.
 */
export function getLayerFrames(
  layer: LabelmapLayer,
  labelmap: LabelmapData,
  imageCache: ExportCache
): ExportFrame[] {
  const volume = layer.volumeId ? imageCache.getVolume(layer.volumeId) : undefined;
  const imageIds = layer.imageIds?.length ? layer.imageIds : (volume?.imageIds ?? []);
  const referencedImageIds =
    layer.referencedImageIds ?? labelmap.referencedImageIds ?? volume?.referencedImageIds;
  return imageIds.map((imageId, index) => ({
    imageId,
    referencedImageId:
      imageCache.getImage(imageId)?.referencedImageId ?? referencedImageIds?.[index],
  }));
}

/**
 * Collects what a SEG export of a labelmap segmentation writes: every layer,
 * with the segment of each label value, and the exact source image of each
 * frame. The frames of all layers are put on one list of source images, in
 * the order the layers first name them, so each frame keeps its own source
 * image whatever layer it is in, a frame of an oblique or a 4D source
 * included.
 *
 * Each SegmentSequence item of `metadata` (by segment index) is written with
 * the DICOM attributes that its segment was loaded with, if any (see
 * `withSegmentAttributes`): a stored SEG keeps the coded properties of its
 * segments rather than the made defaults. A segment loaded as AUTOMATIC
 * whose voxels are no longer those it was loaded with is written as
 * SEMIAUTOMATIC (see `asEditedSegment`).
 *
 * @throws when a frame with a segment has no source image or is not cached,
 *   and when two frames of one layer name one source image.
 */
export function buildLabelmapExport(
  segmentation: cstTypes.Segmentation,
  metadata: unknown[],
  imageCache: ExportCache
): LabelmapExport {
  const { segmentationId } = segmentation;
  const labelmap = segmentation.representationData?.Labelmap;
  if (!labelmap) {
    throw new Error(`Segmentation ${segmentationId} has no labelmap to export`);
  }
  const segments = (segmentation.segments ?? {}) as Record<number, unknown>;
  const layers = getLayers(labelmap);
  const labelMaps = getLayerLabelMaps(labelmap, segments, layers);
  const segmentMetadata = (metadata as Item[]).map((item, segmentIndex) =>
    withSegmentAttributes(item, segments[segmentIndex])
  );
  // The digest of the voxels that each segment loaded as AUTOMATIC was loaded with.
  const loadedVoxels = new Map<number, string>();
  segmentMetadata.forEach((item, segmentIndex) => {
    const voxels = item && getLoadedVoxels(segments[segmentIndex]);
    if (voxels) {
      loadedVoxels.set(segmentIndex, voxels);
    }
  });
  const digests = loadedVoxels.size ? createVoxelDigests(loadedVoxels.keys()) : undefined;

  const referencedImageIds: string[] = [];
  const indexOf = new Map<string, number>();
  const frameIndexOf = (referencedImageId: string) => {
    let index = indexOf.get(referencedImageId);
    if (index === undefined) {
      index = referencedImageIds.push(referencedImageId) - 1;
      indexOf.set(referencedImageId, index);
    }
    return index;
  };

  const labelmaps3D: Labelmap3D[] = [];
  const unboundLabels = new Map<string, number[]>();
  const nonEmpty = new Set<number>();
  let maxSegmentIndex = 0;

  for (const layer of layers) {
    const labelToSegmentIndex = labelMaps.get(layer.labelmapId) ?? {};
    const unbound = new Set<number>();
    const labelmaps2D: Labelmap3D['labelmaps2D'] = [];
    for (const frame of getLayerFrames(layer, labelmap, imageCache)) {
      const image = imageCache.getImage(frame.imageId);
      if (!image) {
        throw new Error(
          `Labelmap frame ${frame.imageId} of segmentation ${segmentationId} is not in the ` +
            'cache, so the SEG cannot be written.'
        );
      }
      const pixelData = image.getPixelData();
      const segmentsOnLabelmap = getExportedLabelValues(pixelData, labelToSegmentIndex, unbound);
      if (!segmentsOnLabelmap.length) {
        continue;
      }
      if (!frame.referencedImageId) {
        throw new Error(
          `Labelmap frame ${frame.imageId} of segmentation ${segmentationId} names no ` +
            'source image, so the SEG cannot reference it.'
        );
      }
      const frameIndex = frameIndexOf(frame.referencedImageId);
      if (labelmaps2D[frameIndex]) {
        throw new Error(
          `Layer ${layer.labelmapId} of segmentation ${segmentationId} has two frames on ` +
            `the source image ${frame.referencedImageId}.`
        );
      }
      labelmaps2D[frameIndex] = {
        segmentsOnLabelmap,
        pixelData,
        rows: image.rows,
        columns: image.columns,
      };
      if (
        digests &&
        segmentsOnLabelmap.some(label => loadedVoxels.has(labelToSegmentIndex[label]))
      ) {
        digests.addFrame(frame.referencedImageId, pixelData, label => labelToSegmentIndex[label]);
      }
      nonEmpty.add(frameIndex);
      segmentsOnLabelmap.forEach(labelValue => {
        maxSegmentIndex = Math.max(maxSegmentIndex, labelToSegmentIndex[labelValue]);
      });
    }
    if (unbound.size) {
      unboundLabels.set(layer.labelmapId, [...unbound]);
    }
    if (!labelmaps2D.some(Boolean)) {
      continue;
    }
    labelmaps3D.push({
      segmentsOnLabelmap: [
        ...new Set(labelmaps2D.filter(Boolean).flatMap(frame => frame.segmentsOnLabelmap)),
      ],
      metadata: segmentMetadata,
      labelmaps2D,
      labelToSegmentIndex: getExportLabelToSegmentIndex(labelToSegmentIndex, unbound),
    });
  }
  // Every labelmap3D shares `segmentMetadata`, so this applies to all of them.
  loadedVoxels.forEach((voxels, segmentIndex) => {
    if (digests?.get(segmentIndex) !== voxels) {
      segmentMetadata[segmentIndex] = asEditedSegment(segmentMetadata[segmentIndex]);
    }
  });

  return {
    referencedImageIds,
    labelmaps3D,
    nonEmptyFrameIndices: [...nonEmpty].sort((a, b) => a - b),
    maxSegmentIndex,
    layersOverlap: layersOverlap(labelmaps3D),
    unboundLabels,
  };
}

/** Whether a voxel holds an exported segment in more than one layer. */
function layersOverlap(labelmaps3D: Labelmap3D[]): boolean {
  if (labelmaps3D.length < 2) {
    return false;
  }
  const frameCount = Math.max(...labelmaps3D.map(labelmap3D => labelmap3D.labelmaps2D.length));
  for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
    const frames = labelmaps3D
      .map(labelmap3D => ({ labelmap3D, frame: labelmap3D.labelmaps2D[frameIndex] }))
      .filter(({ frame }) => frame);
    if (frames.length < 2) {
      continue;
    }
    const length = Math.min(...frames.map(({ frame }) => frame.pixelData.length));
    for (let i = 0; i < length; i++) {
      let holders = 0;
      for (const { labelmap3D, frame } of frames) {
        const value = frame.pixelData[i];
        if (value && labelmap3D.labelToSegmentIndex?.[value]) {
          holders += 1;
        }
      }
      if (holders > 1) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Completes the SegmentSequence of a BINARY SEG that the adapter wrote.
 *
 * The adapter's writer keeps only the segments that have voxels, numbers
 * them 1, 2, 3 in the order of their segment index, and drops attributes such
 * as the anatomic region and the tracking identifiers. Here every segment of
 * `layers`, an empty one included, gets its attributes back and the number of
 * its rank among the segment indices. A BINARY SEG numbers its segments from
 * 1 without a gap (PS3.3 C.8.20.2.4), so segments 1 to n keep their numbers
 * and sparse ones keep their order. Each frame gets the new number of its
 * segment, as its reference and as its dimension index.
 */
export function preserveBinarySegments(dataset: Item, layers: Labelmap3D[]): void {
  const encoded = asItems(dataset.SegmentSequence);
  const used = new Set<number>();
  for (const layer of layers) {
    for (const label of layer.segmentsOnLabelmap) {
      used.add(layer.labelToSegmentIndex?.[label] ?? label);
    }
  }
  const written = [...used].sort((a, b) => a - b);
  const metadata = layers[0].metadata as Item[];
  if (encoded.length !== written.length) {
    throw new Error('The binary SEG writer did not emit every nonempty segment');
  }
  const declared = metadata.flatMap((item, segmentIndex) =>
    item && segmentIndex > 0 ? [segmentIndex] : []
  );
  const numberOf = new Map(declared.map((segmentIndex, rank) => [segmentIndex, rank + 1]));
  // The writer's number of each written segment, to the segment's number.
  const renumbered = new Map<number, number>();
  const encodedOf = new Map<number, Item>();
  written.forEach((segmentIndex, position) => {
    const item = encoded[position];
    const source = metadata[segmentIndex];
    if (
      !source ||
      Number(item.SegmentNumber) !== position + 1 ||
      item.SegmentLabel !== source.SegmentLabel
    ) {
      throw new Error('Cannot match a binary SEG frame to its source segment');
    }
    renumbered.set(position + 1, numberOf.get(segmentIndex));
    encodedOf.set(segmentIndex, item);
  });
  const renumber = (value: unknown) => {
    const number = renumbered.get(Number(value));
    if (number === undefined) {
      throw new Error(`A binary SEG frame names segment ${String(value)}, which was not written`);
    }
    return number;
  };

  dataset.SegmentSequence = declared.map(segmentIndex => {
    const SegmentNumber = numberOf.get(segmentIndex);
    const item = encodedOf.get(segmentIndex);
    const source = metadata[segmentIndex];
    return item
      ? { ...item, ...readSegmentAttributes(source), SegmentNumber }
      : { ...source, SegmentNumber };
  });
  const dimension = asItems(dataset.DimensionIndexSequence).findIndex(
    item => Number(item.DimensionIndexPointer) === REFERENCED_SEGMENT_NUMBER_TAG
  );
  // An item that two frames share is renumbered once.
  const done = new Set<Item>();
  for (const frame of asItems(dataset.PerFrameFunctionalGroupsSequence)) {
    for (const identification of asItems(frame.SegmentIdentificationSequence)) {
      if (!done.has(identification)) {
        done.add(identification);
        identification.ReferencedSegmentNumber = renumber(identification.ReferencedSegmentNumber);
      }
    }
    for (const content of dimension < 0 ? [] : asItems(frame.FrameContentSequence)) {
      const values = [content.DimensionIndexValues].flat();
      if (!done.has(content) && values.length > dimension) {
        done.add(content);
        values[dimension] = renumber(values[dimension]);
        content.DimensionIndexValues = values;
      }
    }
  }
}

/** Reads the metadata of an image id, as the Cornerstone metadata provider does. */
export type MetadataReader = { get: (type: string, imageId: string) => unknown };

/**
 * Sets the Slice Thickness of a BINARY SEG to that of its source images.
 *
 * The adapter's BINARY writer takes it from the gap between the first two
 * source images it is given. The export gives it the images that hold a
 * segment, so that gap is 0 for one image and a multiple of the slice spacing
 * for images that are not adjacent. When every source image has the same
 * positive Slice Thickness (of its image plane module, else of its instance,
 * as the adapter reads it for a LABELMAP SEG), the SEG gets that one. Else the
 * SEG keeps the writer's value.
 */
export function setSourceSliceThickness(
  dataset: Item,
  sourceImageIds: string[],
  metadata: MetadataReader
): void {
  const thicknesses = sourceImageIds.map(imageId =>
    [
      (metadata.get('imagePlaneModule', imageId) as { sliceThickness?: unknown })?.sliceThickness,
      (metadata.get('instance', imageId) as Item | undefined)?.SliceThickness,
    ]
      .map(Number)
      .find(thickness => thickness > 0)
  );
  const [first] = thicknesses;
  const measures = asItems(
    asItems(dataset.SharedFunctionalGroupsSequence)[0]?.PixelMeasuresSequence
  )[0];
  if (measures && first && thicknesses.every(thickness => Math.abs(thickness - first) <= 1e-3)) {
    measures.SliceThickness = first;
  }
}

/**
 * The adapter may repeat the sole image used to establish geometry. Keep
 * each actual instance reference once without changing per-frame derivation.
 */
export function deduplicateSourceReferences(dataset: Item): void {
  for (const series of asItems(dataset.ReferencedSeriesSequence)) {
    const items = asItems(series.ReferencedInstanceSequence);
    if (items.length < 2) {
      continue;
    }
    const seen = new Set<string>();
    series.ReferencedInstanceSequence = items.filter(ref => {
      if (!ref.ReferencedSOPInstanceUID) {
        return true;
      }
      const key = [
        ref.ReferencedSOPClassUID,
        ref.ReferencedSOPInstanceUID,
        ref.ReferencedFrameNumber,
      ].join('/');
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }
}
