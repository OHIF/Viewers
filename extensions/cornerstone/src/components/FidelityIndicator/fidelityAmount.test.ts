import i18next from 'i18next';
import { Enums } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { copyDistanceOf, fidelityAmountOf } from './fidelityAmount';
import FidelityIndicator from '../../../../../platform/i18n/src/locales/en-US/FidelityIndicator.json';

const { ImageQualityStatus } = Enums;

function loadState(lowest: number) {
  return {
    lossy: true,
    cause: 'incompleteLoad',
    magnitude: [1, 1, 1],
    progressive: { status: ImageQualityStatus.FAR_REPLICATE, lowest },
  } as Types.ViewportFidelityState;
}

describe('fidelityAmountOf', () => {
  it('decodes the copy distance from the replicate quality', () => {
    // Cornerstone3D marks a copy 32 frames from its source as FAR_REPLICATE + 1/32.
    expect(fidelityAmountOf(loadState(1 + 1 / 32))).toEqual([
      { kind: 'load', key: 'LoadCopyDistance', values: { distance: 32 } },
    ]);
    expect(copyDistanceOf(ImageQualityStatus.ADJACENT_REPLICATE)).toBe(1);
    expect(copyDistanceOf(1.5)).toBe(2);
    expect(copyDistanceOf(1.3)).toBeUndefined();
    expect(copyDistanceOf(ImageQualityStatus.FAR_REPLICATE)).toBeUndefined();
  });

  it('gives the per-axis factors of a reduced volume', () => {
    const state = {
      lossy: true,
      cause: 'memoryBudget',
      magnitude: [2, 2, 1.5],
    } as Types.ViewportFidelityState;

    expect(fidelityAmountOf(state)).toEqual([
      { kind: 'reduction', key: 'ReducedBy', values: { x: '2', y: '2', z: '1.50' } },
    ]);
    expect(fidelityAmountOf({ ...state, magnitude: [1.004, 1, 1] })[0].values.x).toBe('<1.01');
  });

  it('shows the copy distance in the en-US tooltip text', async () => {
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: 'en-US',
      resources: { 'en-US': { FidelityIndicator } },
      interpolation: { escapeValue: false },
    });
    const t = (lowest: number) => {
      const [line] = fidelityAmountOf(loadState(lowest));
      return i18n.t(`FidelityIndicator:${line.key}`, line.values);
    };

    expect(t(1 + 1 / 32)).toContain('up to 32 slices away');
    expect(t(ImageQualityStatus.ADJACENT_REPLICATE)).toBe(FidelityIndicator.LoadCopyAdjacent);
  });
});
