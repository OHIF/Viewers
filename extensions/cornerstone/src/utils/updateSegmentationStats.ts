import { cache, metaData, utilities as csUtils } from '@cornerstonejs/core';
import type { Types as csTypes } from '@cornerstonejs/core';
import {
  annotation as cstAnnotation,
  SegmentBidirectionalTool,
  utilities as cstUtils,
} from '@cornerstonejs/tools';
import type { Types as cstTypes } from '@cornerstonejs/tools';

/** One statistic as the segmentation panel shows it. */
export type NamedStat = {
  name: string;
  label: string;
  value: unknown;
  unit?: string | null;
  order: number;
};

/**
 * The bidirectional annotation of a segment, with its long (`maxMajor`) and
 * short (`maxMinor`) axes as the annotation measures them now.
 */
export type SegmentBidirectionalStat = {
  annotationUID: string;
  value: { maxMajor: number; maxMinor: number };
  unit: string;
};

/** The current measurement of a bidirectional annotation: its length, width and their unit. */
export type BidirectionalMeasurement = { length: number; width: number; unit: string };

export type SegmentCachedStats = Record<string, unknown> & {
  namedStats?: Record<string, NamedStat>;
  bidirectional?: SegmentBidirectionalStat;
  /** The dimension group of a 4D series that `namedStats` describe. */
  dimensionGroupNumber?: number;
};

type ReadableText = Record<string, string>;

/** The area of one pixel, in the unit the ROI tools give areas in ('mm²', 'mm² User', 'cm²'). */
export type PixelArea = { value: number; unit: string };

/**
 * The statistics of a segment that the panel shows, from Cornerstone's
 * native statistics: the ones `readableText` names, labelled and in its order.
 * The area of a planar segment takes the place of the volume when
 * `readableText` names a volume and no area.
 */
export function toNamedStats(
  stats: cstTypes.NamedStatistics | undefined,
  readableText: ReadableText | undefined
): Record<string, NamedStat> {
  const namedStats: Record<string, NamedStat> = {};
  if (!stats || !readableText) {
    return namedStats;
  }
  const order = Object.keys(readableText);
  const sizeInsteadOfVolume = (name: string) =>
    name === 'area' && !readableText.area && !!readableText.volume;
  const add = (name: string, value: unknown, unit?: string | null) => {
    const label = sizeInsteadOfVolume(name) ? 'Area' : readableText[name];
    if (!label || namedStats[name]) {
      return;
    }
    namedStats[name] = {
      name,
      label,
      value,
      unit,
      order: order.indexOf(sizeInsteadOfVolume(name) ? 'volume' : name),
    };
  };
  for (const stat of stats.array ?? []) {
    if (stat?.name) {
      add(stat.name, stat.value, stat.unit);
    }
  }
  for (const name of ['volume', 'area'] as const) {
    if (stats[name]) {
      add(name, stats[name].value, stats[name].unit);
    }
  }
  return namedStats;
}

/**
 * The area of one pixel of a cached image as the ROI tools of a planar
 * viewport measure it (`getCalibratedLengthUnitsAndScale`): the pixel
 * spacing, or the user calibration of the image (`calibrateImageSpacing`), or
 * the ultrasound region that contains the `points` (world positions).
 * Undefined when the image is not in the cache.
 */
export function getPixelArea(
  imageId: string,
  points: readonly csTypes.Point3[] = []
): PixelArea | undefined {
  const image = cache.getImage(imageId);
  if (!image) {
    return undefined;
  }
  const { spacing, origin, direction, calibration } = csUtils.getImageDataMetadata(image);
  // As a planar viewport's image data: the user calibration over the DICOM one.
  const userCalibration = metaData.get('calibratedPixelSpacing', imageId);
  const imageData = {
    spacing,
    hasPixelSpacing: !!csUtils.getCalibratedPixelSize(imageId),
    calibration: userCalibration ? { ...calibration, ...userCalibration } : calibration,
  };
  const handles = points.map(point => {
    const offset = [0, 1, 2].map(axis => point[axis] - origin[axis]);
    const along = (row: number) =>
      offset.reduce((sum, value, axis) => sum + value * direction[row * 3 + axis], 0);
    return [along(0) / spacing[0], along(1) / spacing[1], 0] as csTypes.Point3;
  });
  const { scale, scaleY, areaUnit } = cstUtils.getCalibratedLengthUnitsAndScale(imageData, handles);
  const value = 1 / (scale * scaleY);
  return Number.isFinite(value) && value > 0 ? { value, unit: areaUnit } : undefined;
}

/**
 * The pixel area that all the images share. Undefined when one of them is not
 * cached, or when their pixel areas or units differ: a calibration of one
 * image of several leaves no single area per pixel.
 */
export function getSharedPixelArea(
  imageIds: readonly string[],
  points: readonly csTypes.Point3[] = []
): PixelArea | undefined {
  let shared: PixelArea | undefined;
  for (const imageId of imageIds) {
    const area = getPixelArea(imageId, points);
    if (
      !area ||
      (shared &&
        (area.unit !== shared.unit ||
          Math.abs(area.value - shared.value) > 1e-9 * Math.max(area.value, shared.value)))
    ) {
      return undefined;
    }
    shared ??= area;
  }
  return shared;
}

/**
 * The statistics of a segment drawn on images that are measured one by one,
 * not as the slices of a volume. The size of such a segment is an area, its
 * voxel count times the area of a pixel. Cornerstone gives it a volume of
 * its pixels times a nominal thickness, in mm³, and it ignores a user
 * calibration; that volume, and the lesion glycolysis made from it, are
 * dropped. Without a pixel area there is no size. Returns new statistics.
 */
export function withPlanarSize(
  stats: cstTypes.NamedStatistics,
  pixelArea: PixelArea | undefined
): cstTypes.NamedStatistics {
  const volumeBased = new Set(['volume', 'lesionGlycolysis', 'area']);
  const { volume: _volume, lesionGlycolysis: _glycolysis, area: _area, ...rest } = stats;
  const next = {
    ...rest,
    array: (stats.array ?? []).filter(stat => !volumeBased.has(stat?.name)),
  } as cstTypes.NamedStatistics;
  const count = stats.count?.value;
  if (pixelArea && typeof count === 'number') {
    next.area = {
      name: 'area',
      label: 'Area',
      value: count * pixelArea.value,
      unit: pixelArea.unit,
    };
    next.array.push(next.area);
  }
  return next;
}

/**
 * New cached statistics of a segment with fresh native statistics. The other
 * entries stay: the bidirectional measurement, an imported center. For a 4D
 * series the dimension group they describe is kept beside them. Returns a new
 * object; the stored one is never changed.
 */
export function withSegmentStatistics(
  cachedStats: Record<string, unknown> | undefined,
  stats: cstTypes.NamedStatistics | undefined,
  readableText: ReadableText | undefined,
  dimensionGroupNumber?: number
): SegmentCachedStats | undefined {
  if (!stats) {
    return undefined;
  }
  const next: SegmentCachedStats = {
    ...(cachedStats ?? {}),
    namedStats: toNamedStats(stats, readableText),
  };
  if (dimensionGroupNumber) {
    next.dimensionGroupNumber = dimensionGroupNumber;
  } else {
    delete next.dimensionGroupNumber;
  }
  return next;
}

/**
 * The segment bidirectional annotations of a segment, or of every segment of
 * a segmentation when no index is given.
 */
export function getSegmentBidirectionalAnnotations(
  segmentationId: string,
  segmentIndex?: number
): cstTypes.Annotation[] {
  // Every stroke asks. Cornerstone keeps the annotations of a tool apart from all others.
  return cstAnnotation.state
    .getAnnotations({ toolName: SegmentBidirectionalTool.toolName })
    .filter(
      ({ metadata }) =>
        metadata.segmentationId === segmentationId &&
        (segmentIndex === undefined || metadata.segmentIndex === segmentIndex)
    );
}

const isPositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * The measurement of a bidirectional annotation as its text shows it, in the
 * calibration of its image: the one of the viewport when that viewport
 * measures the annotation, else the first. Undefined until the tool has
 * measured the current handles, which Cornerstone does when a viewport draws
 * the annotation; a read never measures.
 */
export function getBidirectionalMeasurement(
  annotationUID: string,
  viewport?: csTypes.IViewport
): BidirectionalMeasurement | undefined {
  const live = cstAnnotation.get(annotationUID);
  if (!live) {
    return undefined;
  }
  const inViewport = viewport ? live.getMeasurements({ viewport }) : [];
  for (const result of inViewport.length ? inViewport : live.getMeasurements()) {
    const { length, width, unit } = result as Record<string, unknown>;
    if (isPositive(length) && isPositive(width) && typeof unit === 'string' && unit) {
      return { length, width, unit };
    }
  }
  return undefined;
}

/**
 * New cached statistics of a segment with the current measurement of its
 * bidirectional annotation. Undefined without a measurement.
 */
export function withBidirectionalStats(
  cachedStats: Record<string, unknown> | undefined,
  annotationUID: string | undefined,
  measurement: BidirectionalMeasurement | undefined
): SegmentCachedStats | undefined {
  if (!annotationUID || !measurement) {
    return undefined;
  }
  const { length, width, unit } = measurement;
  if (!isPositive(length) || !isPositive(width) || !unit) {
    return undefined;
  }
  return {
    ...(cachedStats ?? {}),
    bidirectional: { annotationUID, value: { maxMajor: length, maxMinor: width }, unit },
  };
}

/** New cached statistics without the bidirectional measurement, or undefined when it has none. */
export function withoutBidirectionalStats(
  cachedStats: Record<string, unknown> | undefined
): SegmentCachedStats | undefined {
  if (!cachedStats || !('bidirectional' in cachedStats)) {
    return undefined;
  }
  const { bidirectional: _removed, ...rest } = cachedStats;
  return rest;
}
