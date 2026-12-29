import { utilities as csUtils, type Types } from '@cornerstonejs/core';
import {
  segmentation as cstSegmentation,
  utilities as cstUtils,
  type Types as cstTypes,
} from '@cornerstonejs/tools';
import { DicomMetadataStore } from '@ohif/core';

import {
  allDimensionGroups,
  getIncompleteDimensionGroups,
  getSegmentationDynamicDisplaySet,
  type DynamicVolume,
} from './dynamicVolume';

/** The tags that record the time of a dimension group, their names and their unit. */
const TIME_TAGS = [{ tag: 'FrameReferenceTime', name: 'Frame Reference Time', unit: 'ms' }];

/**
 * How far the grid of a mask may be from the grid of its 4D series, in
 * millimetres for the origin and the spacing and as a direction cosine, and
 * still be that grid. A labelmap of the series or of its computed image
 * rebuilds the grid from the positions of their images, in floating point.
 * A spacing this close moves the far end of a 1,000 voxel axis by 0.1 mm at
 * most, far less than half a voxel of a 4D series, so one index names the
 * same voxel in both.
 */
export const GRID_TOLERANCE = 1e-4;

/** A segment of a segmentation, read in dimension groups of a 4D volume. */
type SegmentIdentity = {
  segmentationId: string;
  segmentIndex: number;
  /**
   * The label of the segment as a region: the segmentation's, followed by the
   * segment's when the segmentation has more than one segment.
   */
  label: string;
};

export type SegmentTimeData = SegmentIdentity & {
  /** The IJK of each voxel of the segment on the grid of the 4D volume, in index order. */
  ijk: Types.Point3[];
  /**
   * The value of each voxel of the segment in each dimension group asked for,
   * in that order: undefined on a slice of which the group has no image.
   */
  values: Array<Array<number | undefined>>;
};

/** The segments of a segmentation read in a 4D volume, or why it cannot be read. */
export type SegmentationTimeData = { segments: SegmentTimeData[] } | { refusal: string };

function toNumber(value: unknown): number {
  const single = Array.isArray(value) ? value[0] : value;
  if (typeof single === 'number') {
    return single;
  }
  return typeof single === 'string' && single.trim() ? Number(single) : NaN;
}

/**
 * The time of each dimension group of a 4D volume, as the series records it:
 * the tag that the first image of every group has a number for, its name, its
 * unit, and the value of each group, in the order of the groups. Undefined
 * when no tag gives every group a time.
 */
export function getDimensionGroupTimes(
  volume: DynamicVolume
): { tag: string; name: string; unit: string; values: number[] } | undefined {
  const firstImageIds = allDimensionGroups(volume).map(
    group => volume.getDimensionGroupImageIds(group)[0]
  );
  for (const { tag, name, unit } of TIME_TAGS) {
    const values = firstImageIds.map(imageId =>
      toNumber(DicomMetadataStore.getInstanceByImageId(imageId)?.[tag])
    );
    if (values.every(Number.isFinite)) {
      return { tag, name, unit, values };
    }
  }
  return undefined;
}

/**
 * The 4D series of segmentations and the segmentations drawn over each, in
 * their order. A segmentation drawn over the computed image of a 4D series
 * belongs to that series; a segmentation of no 4D series is in no group.
 */
export function groupSegmentationsBySeries<T extends { segmentationId: string }>(
  segmentations: T[],
  {
    getSegmentation,
    getDisplaySetByUID,
  }: {
    getSegmentation: (segmentationId: string) => { source?: { displaySetId?: string } } | undefined;
    getDisplaySetByUID: (displaySetInstanceUID: string) => AppTypes.DisplaySet | undefined;
  }
): Map<AppTypes.DisplaySet, T[]> {
  const bySeries = new Map<AppTypes.DisplaySet, T[]>();
  for (const segmentation of segmentations) {
    const series = getSegmentationDynamicDisplaySet(
      getSegmentation(segmentation.segmentationId),
      getDisplaySetByUID
    );
    if (series) {
      bySeries.set(series, [...(bySeries.get(series) ?? []), segmentation]);
    }
  }
  return bySeries;
}

/** The segments of a segmentation, in the order that it lists them. */
function segmentIndicesOf(segmentation: cstTypes.Segmentation): number[] {
  const listed = Object.keys(segmentation.segments ?? {})
    .map(Number)
    .filter(segmentIndex => segmentIndex > 0 && segmentation.segments[segmentIndex])
    .sort((a, b) => a - b);
  const ordered = (segmentation.segmentOrder ?? []).filter(segmentIndex =>
    listed.includes(segmentIndex)
  );
  return [...new Set([...ordered, ...listed])];
}

/**
 * The name of a segmentation in a report: the label given, else its own,
 * else its fallback label, else its id.
 */
export function getSegmentationName(
  segmentation: { segmentationId: string; label?: string; fallbackLabel?: string },
  label?: string
): string {
  return label || segmentation.label || segmentation.fallbackLabel || segmentation.segmentationId;
}

function gridOf(volume: Types.IImageVolume): Types.VoxelGrid {
  const { dimensions, spacing, origin, direction } = volume;
  return { dimensions, spacing, origin, direction };
}

/**
 * Reads a voxel of a 4D volume in a dimension group: undefined on a slice of
 * which the group has no image, where the voxel manager reads zero.
 */
function readerOf(
  volume: DynamicVolume
): (index: number, dimensionGroupNumber: number) => number | undefined {
  // StreamingDynamicImageVolume adds this accessor to its voxel manager at creation.
  const voxels = volume.voxelManager as unknown as {
    getAtIndexAndDimensionGroup(index: number, dimensionGroupNumber: number): number;
  };
  const [columns, rows] = volume.dimensions;
  const uneven = new Map(
    getIncompleteDimensionGroups(volume).map(group => [
      group,
      volume.getDimensionGroupSliceImageIds(group),
    ])
  );
  return (index, group) => {
    const slices = uneven.get(group);
    return slices && !slices[Math.floor(index / (columns * rows))]
      ? undefined
      : voxels.getAtIndexAndDimensionGroup(index, group);
  };
}

/**
 * Scan each labelmap layer once, after validating the grid of every layer.
 * A voxel of two overlapping regions contributes to both. A different grid
 * needs resampling and cannot safely be compared by index.
 */
function collectSegments<T>(
  segmentation: cstTypes.Segmentation,
  volume: DynamicVolume,
  label: string | undefined,
  create: (segment: SegmentIdentity) => T,
  visit: (segment: T, index: number, layer: Types.IImageVolume) => void
): { segments: T[] } | { refusal: string } {
  const { segmentationId } = segmentation;
  const name = getSegmentationName(segmentation, label);
  if (!segmentation.representationData?.Labelmap) {
    return { refusal: 'it is not a labelmap' };
  }
  const segmentIndices = segmentIndicesOf(segmentation);
  // The segments of each layer, by the label that their voxels hold there.
  const layers = new Map<Types.IImageVolume, Map<number, number>>();
  for (const segmentIndex of segmentIndices) {
    const mask = cstUtils.segmentation.getOrCreateSegmentationVolume(segmentationId, segmentIndex);
    if (!mask?.voxelManager) {
      return { refusal: 'its labelmap cannot be read as a volume' };
    }
    if (mask.isDynamicVolume?.()) {
      return { refusal: 'a single 3D mask shared by all dimension groups is required' };
    }
    if (!csUtils.voxelGrid.voxelGridsEqual(gridOf(mask), gridOf(volume), GRID_TOLERANCE)) {
      return { refusal: 'it is not on the grid of the 4D series' };
    }
    const labels = layers.get(mask) ?? new Map<number, number>();
    labels.set(
      cstSegmentation.helpers.getLabelValueForSegment(segmentation, segmentIndex),
      segmentIndex
    );
    layers.set(mask, labels);
  }

  const single = segmentIndices.length === 1;
  const segments = new Map<number, T>();
  for (const segmentIndex of segmentIndices) {
    const segmentLabel = segmentation.segments[segmentIndex]?.label || 'Segment ' + segmentIndex;
    segments.set(
      segmentIndex,
      create({
        segmentationId,
        segmentIndex,
        label: single ? name : name + ' - ' + segmentLabel,
      })
    );
  }

  for (const [mask, labels] of layers) {
    const { voxelManager } = mask;
    const length = voxelManager.getScalarDataLength();
    for (let index = 0; index < length; index++) {
      const value = voxelManager.getAtIndex(index) as number;
      const segment = value ? segments.get(labels.get(value)) : undefined;
      if (!segment) {
        continue;
      }
      visit(segment, index, mask);
    }
  }
  return { segments: [...segments.values()] };
}

/**
 * Read per-voxel coordinates and values for export. Callers first check that the
 * requested groups are in, since the voxel manager reads an image that is not as zeros.
 */
export function readSegmentationInTime(
  segmentation: cstTypes.Segmentation,
  volume: DynamicVolume,
  {
    dimensionGroupNumbers = allDimensionGroups(volume),
    label,
  }: { dimensionGroupNumbers?: number[]; label?: string } = {}
): SegmentationTimeData {
  const read = readerOf(volume);
  return collectSegments<SegmentTimeData>(
    segmentation,
    volume,
    label,
    segment => ({ ...segment, ijk: [], values: [] }),
    (segment, index, mask) => {
      segment.ijk.push(mask.voxelManager.toIJK(index));
      segment.values.push(dimensionGroupNumbers.map(group => read(index, group)));
    }
  );
}

/** The mean of a segment in each group: undefined in a group without an image of one of its slices. */
type SegmentMeans = SegmentIdentity & { means: Array<number | undefined> };

/** The chart only needs a running sum per group, even for a whole-organ mask. */
export function readSegmentMeansInTime(
  segmentation: cstTypes.Segmentation,
  volume: DynamicVolume
): { segments: SegmentMeans[] } | { refusal: string } {
  const read = readerOf(volume);
  const groups = allDimensionGroups(volume);
  const result = collectSegments(
    segmentation,
    volume,
    undefined,
    segment => ({ ...segment, count: 0, sums: groups.map(() => 0) }),
    (segment, index) => {
      segment.count++;
      for (let i = 0; i < groups.length; i++) {
        segment.sums[i] += read(index, groups[i]) ?? NaN;
      }
    }
  );
  if ('refusal' in result) {
    return result;
  }
  return {
    segments: result.segments.map(({ count, sums, ...segment }) => ({
      ...segment,
      means: count ? sums.map(sum => (Number.isNaN(sum) ? undefined : sum / count)) : [],
    })),
  };
}

/**
 * Names, for the user, the dimension groups in which a segment has no value
 * because the series has no image of one of its slices there. Undefined when
 * it has values in every group.
 */
export function describeGroupsWithoutValues(
  label: string,
  dimensionGroupNumbers: number[]
): string | undefined {
  return dimensionGroupNumbers.length
    ? `${label} in dimension group ${dimensionGroupNumbers.join(', ')} (it has no image of a slice of the segment)`
    : undefined;
}

/**
 * Labels that tell regions apart: a label that an earlier region has gets the
 * number of its occurrence after it, as in "Liver (2)".
 */
export function distinctLabels(labels: string[]): string[] {
  const taken = new Set<string>();
  return labels.map(label => {
    let distinct = label;
    for (let occurrence = 2; taken.has(distinct); occurrence++) {
      distinct = `${label} (${occurrence})`;
    }
    taken.add(distinct);
    return distinct;
  });
}
