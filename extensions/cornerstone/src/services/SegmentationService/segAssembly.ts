import type { Types as cstTypes } from '@cornerstonejs/tools';

/** One labelmap layer of a segmentation (not exported by the tools types). */
export type LabelmapLayer = NonNullable<cstTypes.LabelmapSegmentationData['labelmaps']>[string];
/** Where a segment's voxels live: its layer and its label value there. */
export type SegmentBinding = NonNullable<
  cstTypes.LabelmapSegmentationData['segmentBindings']
>[number];

/** One derived labelmap frame from the SEG adapter. */
export type SegLabelmapImage = {
  imageId: string;
  referencedImageId?: string;
  voxelManager?: {
    getScalarData: () => ArrayLike<number>;
    getWritableScalarData?: () => ArrayLike<number> | undefined;
  };
};

/** One row of `segMetadata.data`; index 0 of that array is the background. */
export type SegSegmentInfo = {
  SegmentNumber: number | string;
  SegmentLabel?: string;
  SegmentAlgorithmType?: string;
  SegmentAlgorithmName?: string;
  SegmentedPropertyCategoryCodeSequence?: { CodeMeaning?: string };
  SegmentedPropertyTypeCodeSequence?: { CodeMeaning?: string };
  rgba?: number[];
  /** What the reader keeps with the segment, such as its DICOM attributes. */
  cachedStats?: Record<string, unknown>;
};

type Centroid = {
  image?: { x: number; y: number; z: number };
  world?: { x: number; y: number; z: number };
};

/**
 * The labelmap data of a loaded SEG. A SEG without overlap is one layer of
 * frames. An overlapping SEG keeps every conflict-free group that the adapter
 * made as its own layer, with explicit segment bindings, so each overlapping
 * segment keeps its own voxels and stays editable.
 *
 * Without `segmentNumberOfLabel`, a voxel value is the segment number, read as
 * stored, and a value only binds a segment the SEG declares. With it, each
 * group is a layer whose voxels hold labels, and every declared segment that
 * a table names is bound to its layer and label, one with no voxel included,
 * so a segment keeps its number whatever label holds it.
 */
export function buildSEGLabelmapData({
  segmentationId,
  labelMapImages,
  overlappingSegments,
  referencedImageIds,
  segmentIndices,
  segmentNumberOfLabel,
}: {
  segmentationId: string;
  /** The adapter's groups, one conflict-free group per layer. */
  labelMapImages: SegLabelmapImage[][];
  overlappingSegments?: boolean;
  referencedImageIds: string[];
  /** The declared segment numbers. */
  segmentIndices: Iterable<number>;
  /**
   * For each group of `labelMapImages`, the segment number of each label its
   * voxels hold. A reader gives it when it stores segments under labels other
   * than their numbers, such as a number above 255 in an 8-bit frame.
   */
  segmentNumberOfLabel?: Record<number, number>[];
}): cstTypes.LabelmapSegmentationData {
  if (segmentNumberOfLabel && segmentNumberOfLabel.length !== labelMapImages.length) {
    throw new Error(
      `SEG ${segmentationId}: ${segmentNumberOfLabel.length} label tables for ` +
        `${labelMapImages.length} labelmap groups`
    );
  }
  const groups = labelMapImages
    .map((images, index) => ({ images, labels: segmentNumberOfLabel?.[index] }))
    .filter(({ images }) => images?.length);
  if (!groups.length) {
    throw new Error('SEG reading failed: no labelmap frames');
  }
  for (const { images } of groups) {
    if (images.length !== referencedImageIds.length) {
      throw new Error(
        `SEG ${segmentationId}: a labelmap group has ${images.length} frames for ` +
          `${referencedImageIds.length} referenced images`
      );
    }
  }

  if (!segmentNumberOfLabel && (!overlappingSegments || groups.length === 1)) {
    return {
      imageIds: groups[0].images.map(image => image.imageId),
      referencedImageIds,
    };
  }

  const declared = new Set(segmentIndices);
  const labelmaps: Record<string, LabelmapLayer> = {};
  const segmentBindings: Record<number, SegmentBinding> = {};

  groups.forEach(({ images, labels }, index) => {
    const labelmapId = layerId(segmentationId, index);
    labelmaps[labelmapId] = {
      labelmapId,
      storageKind: 'stack',
      imageIds: images.map(image => image.imageId),
      referencedImageIds,
    };
    // The adapter packs segments without overlap into each group, so which
    // group holds a segment is only in the pixels.
    for (const value of distinctLabels(images)) {
      const segmentIndex = labels ? labels[value] : value;
      if (!declared.has(segmentIndex)) {
        continue;
      }
      if (segmentBindings[segmentIndex]) {
        throw new Error(`SEG ${segmentationId}: segment ${segmentIndex} is in two overlap groups`);
      }
      segmentBindings[segmentIndex] = { labelmapId, labelValue: value };
    }
  });

  // A segment with no voxel goes to the first layer whose table names it. Its
  // label is free there: a voxel with that label would be the segment's own.
  groups.forEach(({ labels }, index) => {
    for (const [label, segmentIndex] of Object.entries(labels ?? {})) {
      if (declared.has(segmentIndex) && !segmentBindings[segmentIndex]) {
        segmentBindings[segmentIndex] = {
          labelmapId: layerId(segmentationId, index),
          labelValue: Number(label),
        };
      }
    }
  });

  return {
    primaryLabelmapId: layerId(segmentationId, 0),
    labelmaps,
    segmentBindings,
  };
}

export function layerId(segmentationId: string, index: number): string {
  return `${segmentationId}-layer-${index}`;
}

function distinctLabels(group: SegLabelmapImage[]): Set<number> {
  const values = new Set<number>();
  for (const image of group) {
    const voxelManager = image.voxelManager;
    const data = voxelManager?.getWritableScalarData?.() ?? voxelManager?.getScalarData();
    if (!data) {
      continue;
    }
    let previous = 0;
    for (let i = 0; i < data.length; i++) {
      const value = data[i];
      // Labels come in runs: add each run once.
      if (value !== 0 && value !== previous) {
        values.add(value);
      }
      previous = value;
    }
  }
  return values;
}

/**
 * The segment rows of a SEG, keyed by SegmentNumber. Every declared segment
 * gets a row, whatever its number. The color is the stored color that an
 * export reads back. What the reader keeps with a segment (`cachedStats` of
 * its row of `segmentsInfo`) is kept in the row's `cachedStats`.
 */
export function buildSEGSegments({
  segmentsInfo,
  centroids,
  modifiedTime,
  segmentLabel,
}: {
  segmentsInfo: (SegSegmentInfo | null | undefined)[];
  centroids?: Map<number, Centroid>;
  modifiedTime?: string;
  segmentLabel: (segmentNumber: number) => string;
}): Record<number, Partial<cstTypes.Segment>> {
  const segments: Record<number, Partial<cstTypes.Segment>> = {};
  segmentsInfo.forEach((info, index) => {
    if (index === 0 || !info) {
      return;
    }
    const segmentIndex = Number(info.SegmentNumber);
    if (!Number.isSafeInteger(segmentIndex) || segmentIndex < 1) {
      throw new Error(`Invalid SEG SegmentNumber ${info.SegmentNumber}`);
    }
    const centroid = centroids?.get(index);
    const image = centroid?.image ?? { x: 0, y: 0, z: 0 };
    const world = centroid?.world ?? { x: 0, y: 0, z: 0 };
    segments[segmentIndex] = {
      segmentIndex,
      label: info.SegmentLabel || segmentLabel(segmentIndex),
      locked: false,
      ...(info.rgba ? { color: [...info.rgba] as cstTypes.Segment['color'] } : {}),
      cachedStats: {
        ...(info.cachedStats ?? {}),
        center: {
          image: [image.x, image.y, image.z],
          world: [world.x, world.y, world.z],
        },
        modifiedTime,
        category: info.SegmentedPropertyCategoryCodeSequence?.CodeMeaning ?? '',
        type: info.SegmentedPropertyTypeCodeSequence?.CodeMeaning ?? '',
        algorithmType: info.SegmentAlgorithmType,
        algorithmName: info.SegmentAlgorithmName,
      },
    };
  });
  return segments;
}

/** The first referenced image whose frame holds a label, for the first jump. */
export function firstSegmentedReferencedImageId(
  labelMapImages: SegLabelmapImage[][],
  referencedImageIds: string[]
): string | null {
  for (let i = 0; i < referencedImageIds.length; i++) {
    for (const group of labelMapImages) {
      const voxelManager = group?.[i]?.voxelManager;
      const data = voxelManager?.getWritableScalarData?.() ?? voxelManager?.getScalarData();
      if (data && hasLabel(data)) {
        return group[i].referencedImageId ?? referencedImageIds[i];
      }
    }
  }
  return null;
}

function hasLabel(data: ArrayLike<number>): boolean {
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== 0) {
      return true;
    }
  }
  return false;
}
