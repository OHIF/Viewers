import { Enums } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { copyDistanceOf, fidelityAmountOf } from './fidelityAmount';

const { ImageQualityStatus } = Enums;

describe('fidelityAmountOf', () => {
  it('gives the copy distance of a load that shows copied slices', () => {
    // Cornerstone3D marks a copy 32 frames from its source as FAR_REPLICATE + 1/32.
    const state = {
      lossy: true,
      cause: 'incompleteLoad',
      magnitude: [1, 1, 1],
      progressive: { status: ImageQualityStatus.FAR_REPLICATE, lowest: 1 + 1 / 32 },
    } as Types.ViewportFidelityState;

    expect(fidelityAmountOf(state)).toEqual([
      { kind: 'load', key: 'LoadCopyDistance', values: { count: 32 } },
    ]);
  });

  it('gives the per-axis factors of a reduced volume', () => {
    const state = {
      lossy: true,
      cause: 'memoryBudget',
      magnitude: [2, 2, 1.5],
    } as Types.ViewportFidelityState;

    expect(fidelityAmountOf(state)).toEqual([
      { kind: 'reduction', key: 'ReducedBy', values: { x: '2', y: '2', z: '1.5' } },
    ]);
  });

  it('gives no line for a lossless view', () => {
    expect(fidelityAmountOf({ lossy: false, magnitude: [2, 2, 1] })).toEqual([]);
  });
});

describe('copyDistanceOf', () => {
  it('decodes the replicate quality into the distance of the farthest copy', () => {
    expect(copyDistanceOf(ImageQualityStatus.ADJACENT_REPLICATE)).toBe(1);
    expect(copyDistanceOf(1 + 1 / 27)).toBe(27);
    expect(copyDistanceOf(ImageQualityStatus.FAR_REPLICATE)).toBeUndefined();
  });
});
