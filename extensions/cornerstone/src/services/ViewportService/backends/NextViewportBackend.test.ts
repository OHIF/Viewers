import { metaData, utilities as csUtils } from '@cornerstonejs/core';
import { getDefaultVoiRangeFromMetadata } from './NextViewportBackend';

describe('getDefaultVoiRangeFromMetadata', () => {
  afterEach(() => jest.restoreAllMocks());

  const mockModules = voiLutModule =>
    jest
      .spyOn(metaData, 'get')
      .mockImplementation(type =>
        type === 'voiLutModule' ? voiLutModule : { pixelRepresentation: 0 }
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
});
