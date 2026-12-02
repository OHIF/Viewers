import { Enums } from '@cornerstonejs/core';
import { getViewportAdapter } from '../adapter/getViewportAdapter';
import { NextViewportBackend } from './NextViewportBackend';
import type { IViewportServiceInternals } from './IViewportServiceInternals';

const { VOILUTFunctionType } = Enums;

/** Minimal native ("next") viewport for the LUT presentation round trip. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeNextViewport(presentation: Record<string, unknown> = {}): any {
  return {
    id: 'next-viewport',
    setDisplaySets: jest.fn().mockResolvedValue(undefined),
    setDisplaySetPresentation: jest.fn(),
    setViewState: jest.fn(),
    getViewState: jest.fn().mockReturnValue({}),
    getCurrentMode: jest.fn().mockReturnValue('stack'),
    getSourceDataId: jest.fn().mockReturnValue('source-uid'),
    getDisplaySetPresentation: jest.fn().mockReturnValue(presentation),
    getDefaultVOIRange: jest.fn().mockReturnValue(undefined),
  };
}

describe('NextViewportBackend.setLutPresentation', () => {
  const backend = new NextViewportBackend({} as IViewportServiceInternals);

  it('keeps the VOI LUT Function through a store and restore (#6492)', () => {
    const voiRange = { lower: 10, upper: 90 };
    const before = makeNextViewport({
      voiRange,
      voiLUTFunction: VOILUTFunctionType.LINEAR_EXACT,
      invert: false,
    });
    // what CornerstoneViewportService stores before a layout change
    const properties = getViewportAdapter(before).getPresentation();

    const after = makeNextViewport();
    backend.setLutPresentation(after, { viewportType: 'stack', properties });

    expect(after.setDisplaySetPresentation).toHaveBeenCalledWith({
      voiRange,
      voiLUTFunction: VOILUTFunctionType.LINEAR_EXACT,
      invert: false,
    });
  });

  it('keeps the VOI LUT Function when the VOI range is the computed default', () => {
    const after = makeNextViewport();
    backend.setLutPresentation(after, {
      viewportType: 'stack',
      // _getLutPresentation removes a computed voiRange before the store
      properties: { voiLUTFunction: VOILUTFunctionType.SAMPLED_SIGMOID } as never,
    });

    expect(after.setDisplaySetPresentation).toHaveBeenCalledWith({
      voiLUTFunction: VOILUTFunctionType.SAMPLED_SIGMOID,
    });
  });

  it('does not set a VOI LUT Function the presentation does not have', () => {
    const after = makeNextViewport();
    backend.setLutPresentation(after, {
      viewportType: 'stack',
      properties: { voiRange: { lower: 0, upper: 1 } },
    });

    expect(after.setDisplaySetPresentation).toHaveBeenCalledWith({
      voiRange: { lower: 0, upper: 1 },
    });
  });
});
