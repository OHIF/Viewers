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
 * The reduction line names the slices and the image size, because a volume is
 * mostly reduced in slices only. It gives columns × rows × slices only when the
 * columns and the rows have different factors.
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
    lines.push(
      x !== y
        ? { kind: 'reduction', key: 'ReducedBy', values: { x, y, z } }
        : x === '1'
          ? { kind: 'reduction', key: 'ReducedSlices', values: { z } }
          : z === '1'
            ? { kind: 'reduction', key: 'ReducedImage', values: { size: x } }
            : { kind: 'reduction', key: 'ReducedImageAndSlices', values: { size: x, z } }
    );
  }

  return lines;
}
