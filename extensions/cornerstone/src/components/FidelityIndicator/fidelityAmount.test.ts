import i18next from 'i18next';
import { Enums } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { fidelityAmountOf } from './fidelityAmount';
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
  it('picks the load line and the reduction line from the state', () => {
    // Cornerstone3D marks a copy 32 frames from its source as FAR_REPLICATE + 1/32.
    expect(fidelityAmountOf(loadState(1 + 1 / 32))).toEqual([
      { kind: 'load', key: 'LoadCopyDistance', values: { distance: 32 } },
    ]);
    expect(fidelityAmountOf(loadState(ImageQualityStatus.FAR_REPLICATE))).toEqual([
      { kind: 'load', key: 'LoadCopiedSlices' },
    ]);
    expect(
      fidelityAmountOf({ lossy: true, cause: 'memoryBudget', magnitude: [2, 2, 1.5] })
    ).toEqual([{ kind: 'reduction', key: 'ReducedBy', values: { x: '2', y: '2', z: '1.50' } }]);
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
