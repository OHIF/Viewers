import { Enums } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

const { ImageQualityStatus } = Enums;

/** One tooltip line: an i18n key of the `FidelityIndicator` namespace and its values. */
export type FidelityAmountLine = {
  kind: 'load' | 'reduction';
  key: string;
  values?: Record<string, string | number>;
};

function formatFactor(value: number): string {
  return String(Number(value.toFixed(2)));
}

/**
 * The largest distance, in slices, from a shown copy to the slice that it
 * copies, while a load shows copies of nearby slices in place of the slices
 * that did not arrive yet.
 *
 * Cornerstone3D gives a copy `distance` frames from its source the quality
 * `ADJACENT_REPLICATE` (distance 1) or `FAR_REPLICATE + 1 / distance`
 * (`replicateQualityOf` in `coarseInterleavedRetrieve.ts`), and
 * `progressive.lowest` reports the lowest quality, so the farthest copy.
 * Returns undefined when the quality states no distance.
 */
export function copyDistanceOf(lowest: number | undefined): number | undefined {
  if (lowest === ImageQualityStatus.ADJACENT_REPLICATE) {
    return 1;
  }
  if (
    lowest === undefined ||
    lowest <= ImageQualityStatus.FAR_REPLICATE ||
    lowest >= ImageQualityStatus.ADJACENT_REPLICATE
  ) {
    return undefined;
  }
  return Math.round(1 / (lowest - ImageQualityStatus.FAR_REPLICATE));
}

/**
 * The quantified detail lines of the tooltip (VF-INFO-3): the copy distance of
 * a load that shows copies of nearby slices, and the per-axis reduction
 * factors of a reduced volume. Empty when the state gives no amount.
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
    const distance = copyDistanceOf(lowest);
    lines.push(
      distance
        ? { kind: 'load', key: 'LoadCopyDistance', values: { count: distance } }
        : { kind: 'load', key: 'LoadCopiedSlices' }
    );
  }

  const magnitude = state.magnitude;
  if (magnitude?.some(factor => factor > 1 + 1e-6)) {
    const [x, y, z] = magnitude.map(formatFactor);
    lines.push({ kind: 'reduction', key: 'ReducedBy', values: { x, y, z } });
  }

  return lines;
}
