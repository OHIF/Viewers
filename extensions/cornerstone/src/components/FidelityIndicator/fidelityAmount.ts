import {
  Enums,
  ProgressiveRetrieveImages,
  formatReductionFactor,
  isReduced,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

const { ImageQualityStatus } = Enums;

/** One tooltip line: an i18n key of the `FidelityIndicator` namespace and its values. */
export type FidelityAmountLine = {
  kind: 'load' | 'reduction';
  key: string;
  values?: Record<string, string | number>;
};

/**
 * The quantified detail lines of the tooltip (VF-INFO-3): the copy distance of
 * a load that shows copies of nearby slices, and the reduction factors of a
 * reduced volume. Empty when the state gives no amount.
 *
 * A reduction gives one line for the slices and one for the image size, each
 * only when that factor is above 1. The lines follow the cause line, for
 * example "Reduced to fit this device". The image size line gives columns × rows
 * only when the two factors differ.
 *
 * `progressive.lowest` is the quality of the farthest copy, and
 * `ProgressiveRetrieveImages.replicateDistanceOf` gives its distance in slices.
 * With several volumes, the amount describes the worst volume only
 * (Cornerstone3D takes `magnitude` and `progressive` from the worst volume).
 */
export function fidelityAmountOf(
  state: Types.ViewportFidelityState | null | undefined
): FidelityAmountLine[] {
  if (!state?.lossy) {
    return [];
  }
  const lines: FidelityAmountLine[] = [];
  const lowest = state.progressive?.lowest;

  if (
    state.cause === 'incompleteLoad' &&
    lowest !== undefined &&
    lowest < ImageQualityStatus.SUBRESOLUTION
  ) {
    const distance = ProgressiveRetrieveImages.replicateDistanceOf(lowest);
    lines.push(
      distance === 1
        ? { kind: 'load', key: 'LoadCopyAdjacent' }
        : distance
          ? { kind: 'load', key: 'LoadCopyDistance', values: { distance } }
          : { kind: 'load', key: 'LoadCopiedSlices' }
    );
  }

  const magnitude = state.magnitude;
  if (magnitude && isReduced(magnitude)) {
    const [x, y, z] = magnitude.map(formatReductionFactor);
    if (z !== '1') {
      lines.push({ kind: 'reduction', key: 'ReducedSlices', values: { z } });
    }
    if (x !== y) {
      lines.push({ kind: 'reduction', key: 'ReducedColumnsRows', values: { x, y } });
    } else if (x !== '1') {
      lines.push({ kind: 'reduction', key: 'ReducedImage', values: { size: x } });
    }
  }

  return lines;
}
