import { metaData, utilities as csUtils } from '@cornerstonejs/core';
import { getDefaultVoiRangeFromMetadata } from './NextViewportBackend';

describe('getDefaultVoiRangeFromMetadata', () => {
  afterEach(() => jest.restoreAllMocks());

  const mockModules = (voiLutModule, other = {}) =>
    jest
      .spyOn(metaData, 'get')
      .mockImplementation(type =>
        type === 'voiLutModule' ? voiLutModule : (other[type] ?? { pixelRepresentation: 0 })
      );

  // The user experience must have this: a native viewport shows a VOI LUT
  // Sequence over its own input range, as a legacy stack does, not over the window.
  it('gives the input range of the VOI LUT Sequence before the window', () => {
    mockModules({
      windowCenter: [40],
      windowWidth: [400],
      voiLUTSequence: [{ LUTDescriptor: [4, 100, 16], LUTData: [0, 10, 20, 30] }],
    });

    expect(getDefaultVoiRangeFromMetadata('image')).toEqual({ lower: 100, upper: 103 });
  });

  it('gives the window when the sequence has no usable LUT Data', () => {
    mockModules({
      windowCenter: [40],
      windowWidth: [400],
      voiLUTSequence: [{ LUTDescriptor: [4, 100, 16], LUTData: { BulkDataURI: 'x' } }],
    });

    expect(getDefaultVoiRangeFromMetadata('image')).toEqual(
      csUtils.windowLevel.toLowHighRange(400, 40)
    );
  });

  // The user experience must have this: a prescaled PT in SUV opens at 0..5, as
  // on a legacy stack, and not black under its stored-value window.
  it('gives no range to a PT with SUV factors, so Cornerstone3D chooses', () => {
    mockModules(
      { windowCenter: [4000], windowWidth: [8000] },
      { generalSeriesModule: { modality: 'PT' }, scalingModule: { suvbw: 0.001 } }
    );

    expect(getDefaultVoiRangeFromMetadata('image')).toBeUndefined();
  });
});
