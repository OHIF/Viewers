import { mergeNamedStats, statisticsGroup } from './segmentStatistics';
import * as cornerstoneTools from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

interface BidirectionalAxis {
  length: number;
  // Add other axis properties as needed
}

interface BidirectionalData {
  majorAxis: BidirectionalAxis;
  minorAxis: BidirectionalAxis;
}

/** Compute deltas. Applying a result to the latest cache keeps independent
 * measurements and results from other dimension groups intact. */
export async function calculateSegmentStats({
  segmentation,
  segmentationId,
  readableText,
  viewport,
}: {
  viewport?: Types.IViewport;
  segmentation: any;
  segmentationId: string;
  readableText: any;
}) {
  if (!segmentation) {
    console.debug('No segmentation found for id:', segmentationId);
    return null;
  }

  const segmentIndices = Object.keys(segmentation.segments)
    .map(index => parseInt(index))
    .filter(index => index > 0); // Filter out segment 0 which is typically background

  if (segmentIndices.length === 0) {
    console.debug('No segments found in segmentation:', segmentationId);
    return null;
  }

  const group = statisticsGroup(viewport, segmentation);
  const stats = await cornerstoneTools.utilities.segmentation.getStatistics({
    segmentationId,
    segmentIndices,
    mode: 'individual',
    viewport,
  });

  if (!stats) {
    return null;
  }

  const changes = new Map<number, Record<string, unknown>>();
  const names = Object.keys(readableText ?? {});

  for (const [key, statsForSegment] of Object.entries(stats)) {
    const segment = segmentation.segments[key];
    if (!segment) {
      console.warn('Segment not found to update cached stats:', Number(key));
      continue;
    }
    if (!statsForSegment?.array) {
      if (!segment.cachedStats) changes.set(Number(key), undefined);
      continue;
    }
    const namedStats = {};
    const add = stat => {
      if (!stat?.name || !readableText?.[stat.name]) return;
      const { name, value, unit } = stat;
      namedStats[name] = {
        name,
        label: readableText[name],
        value,
        unit,
        order: names.indexOf(name),
      };
    };
    statsForSegment.array.forEach(add);
    if (statsForSegment.volume && !namedStats['volume']) {
      add({ ...statsForSegment.volume, name: 'volume' });
    }
    changes.set(Number(key), namedStats);
  }

  return changes.size ? { changes, group } : null;
}

/**
 * Updates a segment's statistics with bidirectional measurement data
 *
 * @param segmentationId - The ID of the segmentation
 * @param segmentIndex - The index of the segment to update
 * @param bidirectionalData - The bidirectional measurement data to add
 * @param segmentationService - The segmentation service to use for updating the segment
 * @returns Whether the update was successful
 */
export function updateSegmentBidirectionalStats({
  segmentationId,
  segmentIndex,
  bidirectionalData,
  segmentationService,
  annotation,
  dimensionGroupNumber,
}: {
  dimensionGroupNumber?: number;
  segmentationId: string;
  segmentIndex: number;
  bidirectionalData: BidirectionalData;
  segmentationService: AppTypes.SegmentationService;
  annotation: any;
}) {
  if (!segmentationId || segmentIndex === undefined || !bidirectionalData) {
    console.debug('Missing required data for bidirectional stats update');
    return null;
  }

  const segmentation = segmentationService.getSegmentation(segmentationId);
  if (!segmentation || !segmentation.segments[segmentIndex]) {
    console.debug('Segment not found:', segmentIndex, 'in segmentation:', segmentationId);
    return null;
  }

  const segment = segmentation.segments[segmentIndex];
  const { majorAxis, minorAxis, maxMajor, maxMinor } = bidirectionalData;
  if (!majorAxis || !minorAxis) {
    console.debug('Missing major or minor axis data');
    return null;
  }

  if (!(maxMajor > 0 && maxMinor > 0)) return null;
  const bidirectional = {
    name: 'bidirectional',
    label: 'Bidirectional',
    annotationUID: annotation.annotationUID,
    value: { maxMajor, maxMinor, majorAxis, minorAxis },
    unit: 'mm',
  };
  const cachedStats = mergeNamedStats(segment.cachedStats, { bidirectional }, dimensionGroupNumber);
  return {
    ...segmentation,
    segments: { ...segmentation.segments, [segmentIndex]: { ...segment, cachedStats } },
  };
}
