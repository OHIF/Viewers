import { Enums } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

const { ImageQualityStatus } = Enums;

/** One tooltip line: an i18n key of the `FidelityIndicator` namespace and its values. */
export type FidelityAmountLine = {
  kind: 'load' | 'reduction';
  key: string;
  values?: Record<string, string | number>;
};

// shortcut: copy of CS3D isReduced/formatReductionFactor (not exported from @cornerstonejs/core); use the export once CS3D has one.
function isReduced(factors: number[]): boolean {
  return factors.some(factor => factor > 1 + 1e-6);
}

function formatReductionFactor(value: number): string {
  const rounded = Math.round(value);
  const text = Math.abs(value - rounded) < 1e-6 ? String(rounded) : value.toFixed(2);
  return text === '1.00' && value > 1 ? '<1.01' : text;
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
  // shortcut: depends on the private replicateQualityOf encoding in CS3D coarseInterleavedRetrieve.ts; replace with a CS3D field/export when one exists.
  if (lowest === ImageQualityStatus.ADJACENT_REPLICATE) {
    return 1;
  }
  if (
    lowest === undefined ||
    lowest <= ImageQualityStatus.FAR_REPLICATE ||
    lowest > ImageQualityStatus.FAR_REPLICATE + 0.5
  ) {
    return undefined;
  }
  const distance = 1 / (lowest - ImageQualityStatus.FAR_REPLICATE);
  // Only a whole 1/distance is the CS3D encoding; any other value states no distance.
  return Math.abs(distance - Math.round(distance)) < 1e-3 ? Math.round(distance) : undefined;
}

/**
 * The quantified detail lines of the tooltip (VF-INFO-3): the copy distance of
 * a load that shows copies of nearby slices, and the per-axis reduction
 * factors of a reduced volume. Empty when the state gives no amount.
 * With several volumes, the amount describes the worst volume only (Cornerstone3D takes `magnitude` and `progressive` from the worst line).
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
    lines.push({ kind: 'reduction', key: 'ReducedBy', values: { x, y, z } });
  }

  return lines;
}
