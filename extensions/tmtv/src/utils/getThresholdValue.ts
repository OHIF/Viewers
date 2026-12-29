import { utilities as csUtils, type Types } from '@cornerstonejs/core';
import * as csTools from '@cornerstonejs/tools';
import { getPetUnit, type PetUnit } from './petVolume';

export type ThresholdConfig = {
  /** `range`: the ranges below; otherwise the PT maximum of the ROIs times `weight`. */
  strategy: 'range' | 'roi_stat';
  /** An explicit range is meaningful only in the units in which it was entered. */
  ptUnit?: PetUnit;
  ctLower?: number | string;
  ctUpper?: number | string;
  ptLower?: number | string;
  ptUpper?: number | string;
  weight?: number | string;
};

export type ThresholdValues = {
  ptLower: number;
  ptUpper: number;
  ctLower: number;
  ctUpper: number;
};

/**
 * The largest PT value inside the rectangles, read from the dimension group
 * that the pane shows (a 4D PT shows one group at a time).
 */
function getMaxInRectangles(
  annotations: csTools.Types.Annotation[],
  ptVolume: Types.IImageVolume,
  viewport?: Types.IViewport
): number {
  const volume = viewport ? csUtils.getViewportVolume(viewport, ptVolume) : ptVolume;
  const boundsIJK = csTools.utilities.rectangleROITool.getBoundsIJKFromRectangleAnnotations(
    annotations,
    volume
  );
  let max = -Infinity;
  if (!boundsIJK) {
    return max;
  }
  volume.voxelManager.forEach(
    ({ value }) => {
      if ((value as number) > max) {
        max = value as number;
      }
    },
    { boundsIJK }
  );
  return max;
}

function numeric(value: string | number | undefined): number {
  if (value == null || (typeof value === 'string' && !value.trim())) {
    return NaN;
  }
  return Number(value);
}

/**
 * The PT and CT ranges of a rectangle threshold: the ranges of the
 * configuration, or every PT value from `weight` times the largest PT value
 * of the ROIs (any CT value). Undefined for a range in another unit than the
 * PT has, and for any threshold on a PT whose images are on several scales.
 */
export default function getThresholdValues(
  annotationUIDs: string[],
  ptVolume: Types.IImageVolume,
  config: ThresholdConfig,
  viewport?: Types.IViewport
): ThresholdValues | undefined {
  const unit = getPetUnit(ptVolume.imageIds, ptVolume);
  if (unit === 'mixed') {
    return;
  }
  if (config.strategy === 'range') {
    const ptLower = numeric(config.ptLower);
    const ptUpper = numeric(config.ptUpper);
    const ctLower = numeric(config.ctLower);
    const ctUpper = numeric(config.ctUpper);
    if (
      (config.ptUnit ?? 'SUV') !== unit ||
      ![ptLower, ptUpper, ctLower, ctUpper].every(Number.isFinite) ||
      ptLower > ptUpper ||
      ctLower > ctUpper
    ) {
      return;
    }
    return { ptLower, ptUpper, ctLower, ctUpper };
  }

  const weight = numeric(config.weight);
  if (config.strategy !== 'roi_stat' || !Number.isFinite(weight) || weight < 0 || weight > 1) {
    return;
  }
  const annotations = annotationUIDs
    .map(annotationUID => csTools.annotation.state.getAnnotation(annotationUID))
    .filter(Boolean);
  if (!annotations.length || annotations.length !== annotationUIDs.length) {
    return;
  }
  const ptMax = getMaxInRectangles(annotations, ptVolume, viewport);
  if (!Number.isFinite(ptMax)) {
    return;
  }

  return {
    ctLower: -Infinity,
    ctUpper: +Infinity,
    ptLower: weight * ptMax,
    ptUpper: +Infinity,
  };
}
