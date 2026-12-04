import { Enums, cache, metaData, utilities } from '@cornerstonejs/core';

import { getViewportAdapter } from '../../services/ViewportService/adapter';
import { LegacyViewportBackend } from '../../services/ViewportService/backends/LegacyViewportBackend';
import { NextViewportBackend } from '../../services/ViewportService/backends/NextViewportBackend';
import type { IViewportServiceInternals } from '../../services/ViewportService/backends/IViewportServiceInternals';
import type { LutPresentation } from '../../types/Presentation';
import {
  captureLutProperties,
  cleanLutProperties,
  getDefaultVolumeVOIRange,
  toStackLutProperties,
} from './lutPresentationProperties';

const { ViewportType } = Enums;

const CT = 'ct-display-set';
const PT = 'pt-display-set';
const ctVolumeId = `cornerstoneStreamingImageVolume:${CT}`;
const ptVolumeId = `cornerstoneStreamingImageVolume:${PT}`;

/** Legacy stack: getProperties() reports the one layer it shows */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function makeStackViewport(properties: Record<string, unknown> = {}): any {
  return {
    id: 'stack',
    type: ViewportType.STACK,
    getProperties: jest.fn().mockReturnValue(properties),
    setProperties: jest.fn(),
  };
}

/** Legacy volume: getProperties(volumeId) reports one layer per volume */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function makeVolumeViewport(propertiesByVolumeId: Record<string, unknown> = {}): any {
  return {
    id: 'volume',
    type: ViewportType.ORTHOGRAPHIC,
    getAllVolumeIds: jest.fn().mockReturnValue(Object.keys(propertiesByVolumeId)),
    getProperties: jest.fn((volumeId: string) => propertiesByVolumeId[volumeId]),
    setProperties: jest.fn(),
  };
}

/** Native viewport: one presentation per display set binding */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
function makeNativeViewport(presentationByDataId: Record<string, unknown> = {}): any {
  return {
    id: 'native',
    setDisplaySets: jest.fn(),
    setDisplaySetPresentation: jest.fn(),
    setViewState: jest.fn(),
    getViewState: jest.fn().mockReturnValue({}),
    getSourceDataId: jest.fn().mockReturnValue(CT),
    getDisplaySetPresentation: jest.fn((dataId: string) => presentationByDataId[dataId]),
    getDefaultVOIRange: jest.fn().mockReturnValue(undefined),
  };
}

const service = {} as IViewportServiceInternals;
const toPresentation = (properties: LutPresentation['properties']): LutPresentation => ({
  viewportType: 'any',
  properties,
});
const noDefaultVOI = () => undefined;

describe('LegacyViewportAdapter.getDataIdForDisplaySet', () => {
  it('matches the volume id of the display set, whatever the loader scheme', () => {
    const adapter = getViewportAdapter(
      makeVolumeViewport({ [`dynamicVolume:${CT}0`]: {}, [`dynamicVolume:${CT}`]: {} })
    );

    expect(adapter.getDataIdForDisplaySet(CT)).toBe(`dynamicVolume:${CT}`);
    expect(adapter.getDataIdForDisplaySet(PT)).toBeUndefined();
  });
});

describe('getDefaultVolumeVOIRange', () => {
  afterEach(() => jest.restoreAllMocks());

  /** A volume of three instances, with metadata modules per imageId */
  const mockVolume = (modulesByImageId: Record<string, Record<string, unknown>>) => {
    jest
      .spyOn(cache, 'getVolume')
      .mockReturnValue({ imageIds: ['first', 'middle', 'last'] } as ReturnType<
        typeof cache.getVolume
      >);
    jest.spyOn(cache, 'getImage').mockReturnValue(undefined);
    jest
      .spyOn(metaData, 'get')
      .mockImplementation((type: string, imageId: string) => modulesByImageId[imageId]?.[type]);
  };

  it("reads the middle instance's first window through its VOI LUT function", () => {
    mockVolume({
      middle: {
        voiLutModule: {
          windowCenter: [40, 300],
          windowWidth: [400, 1500],
          voiLUTFunction: 'LINEAR_EXACT',
        },
      },
    });

    expect(getDefaultVolumeVOIRange(ctVolumeId)).toEqual(
      utilities.windowLevel.toLowHighRange(400, 40, 'LINEAR_EXACT')
    );
  });

  it('falls back to the nearest instance with a window, and accepts a center of 0', () => {
    mockVolume({ last: { voiLutModule: { windowCenter: 0, windowWidth: 200 } } });

    expect(getDefaultVolumeVOIRange(ctVolumeId)).toEqual(
      utilities.windowLevel.toLowHighRange(200, 0)
    );
  });

  it("returns nothing when the default can't be read back", () => {
    mockVolume({
      middle: { voiLutModule: { windowCenter: 40, windowWidth: 400, voiLUTSequence: [{}] } },
    });
    expect(getDefaultVolumeVOIRange(ctVolumeId)).toBeUndefined();

    mockVolume({
      middle: {
        generalSeriesModule: { modality: 'PT' },
        voiLutModule: { windowCenter: 40, windowWidth: 400 },
      },
    });
    expect(getDefaultVolumeVOIRange(ctVolumeId)).toBeUndefined();

    mockVolume({ middle: { voiLutModule: { windowCenter: 40 } } });
    expect(getDefaultVolumeVOIRange(ctVolumeId)).toBeUndefined();

    jest.spyOn(cache, 'getVolume').mockReturnValue(undefined);
    expect(getDefaultVolumeVOIRange(ctVolumeId)).toBeUndefined();
  });
});

describe('toStackLutProperties', () => {
  it('leaves out a colormap without a name, which a stack cannot apply', () => {
    expect(toStackLutProperties({ invert: true, colormap: { opacity: 0.5 } })).toEqual({
      invert: true,
    });
    expect(toStackLutProperties({ colormap: { opacity: 0.5 } })).toBeUndefined();
  });

  it('passes a named colormap through', () => {
    const properties = { colormap: { name: 'hsv' } };

    expect(toStackLutProperties(properties)).toBe(properties);
    expect(toStackLutProperties(undefined)).toBeUndefined();
  });
});

describe('cleanLutProperties', () => {
  it('drops a window the viewport computed', () => {
    expect(
      cleanLutProperties({
        invert: true,
        voiRange: { lower: 0, upper: 100 },
        VOILUTFunction: 'LINEAR',
        isComputedVOI: true,
      })
    ).toEqual({ invert: true });
  });

  it("drops a legacy volume's window when it equals the default window", () => {
    expect(
      cleanLutProperties({ voiRange: { lower: -160, upper: 240 } }, { lower: -160, upper: 240 })
    ).toBeUndefined();
    expect(
      cleanLutProperties({ voiRange: { lower: 0, upper: 80 } }, { lower: -160, upper: 240 })
    ).toEqual({ voiRange: { lower: 0, upper: 80 } });
  });

  it('drops the gray ramp a volume reports, and the "X Ray" ramp an inverted volume reports', () => {
    expect(
      cleanLutProperties({ colormap: { name: 'Grayscale', opacity: 1, threshold: null } })
    ).toBeUndefined();
    expect(
      cleanLutProperties({ invert: true, colormap: { name: 'X Ray', opacity: 1, threshold: null } })
    ).toEqual({ invert: true });
  });

  it('keeps a colormap the user picked', () => {
    expect(cleanLutProperties({ invert: false, colormap: { name: 'X Ray' } })).toEqual({
      invert: false,
      colormap: { name: 'X Ray' },
    });
    expect(
      cleanLutProperties({ colormap: { name: 'hsv', opacity: 0.5, threshold: null } })
    ).toEqual({ colormap: { name: 'hsv', opacity: 0.5, threshold: null } });
    expect(cleanLutProperties({ colormap: { name: 'Grayscale', opacity: 0.4 } })).toEqual({
      colormap: { name: 'Grayscale', opacity: 0.4 },
    });
  });

  it('drops a colormap without a name unless it carries an opacity or a threshold', () => {
    expect(
      cleanLutProperties({ invert: false, colormap: { opacity: 1, threshold: null } })
    ).toEqual({ invert: false });
    expect(cleanLutProperties({ colormap: { opacity: 0.5, threshold: null } })).toEqual({
      colormap: { opacity: 0.5, threshold: null },
    });
  });

  it('keeps the VOI LUT function only when a user set it, and keeps useVOILUTSequence', () => {
    expect(
      cleanLutProperties({
        voiRange: { lower: 0, upper: 80 },
        VOILUTFunction: 'SIGMOID',
        voiLUTFunctionSetByUser: false,
        useVOILUTSequence: false,
      })
    ).toEqual({ voiRange: { lower: 0, upper: 80 }, useVOILUTSequence: false });
    expect(
      cleanLutProperties({ VOILUTFunction: 'LINEAR_EXACT', voiLUTFunctionSetByUser: true })
    ).toEqual({ VOILUTFunction: 'LINEAR_EXACT' });
  });

  it('drops sharpening and smoothing at their default of 0', () => {
    expect(cleanLutProperties({ invert: true, sharpening: 0, smoothing: 0 })).toEqual({
      invert: true,
    });
    expect(cleanLutProperties({ sharpening: 0.4 })).toEqual({ sharpening: 0.4 });
  });

  it('drops an empty opacity list and undefined values', () => {
    expect(
      cleanLutProperties({ colormap: { name: 'hsv', opacity: [] }, preset: undefined })
    ).toEqual({ colormap: { name: 'hsv' } });
  });

  it('does not change the properties it reads', () => {
    const colormap = { name: 'hsv', opacity: [] };
    cleanLutProperties({ colormap, isComputedVOI: true, voiRange: { lower: 0, upper: 1 } });

    expect(colormap).toEqual({ name: 'hsv', opacity: [] });
  });
});

describe('captureLutProperties', () => {
  it('keys a legacy stack by the display set it shows', () => {
    const stack = makeStackViewport({ invert: true, isComputedVOI: true, voiRange: {} });

    expect(captureLutProperties(getViewportAdapter(stack), [CT, PT])).toEqual({
      [CT]: { invert: true },
    });
  });

  it('keys each volume of a legacy fusion viewport by its display set', () => {
    const volume = makeVolumeViewport({
      [ctVolumeId]: { invert: false, voiRange: { lower: -160, upper: 240 } },
      [ptVolumeId]: { colormap: { name: 'hsv', opacity: 0.6 }, voiRange: { lower: 0, upper: 5 } },
    });
    const defaultVOI = (volumeId: string) =>
      volumeId === ctVolumeId ? { lower: -160, upper: 240 } : undefined;

    expect(captureLutProperties(getViewportAdapter(volume), [CT, PT], defaultVOI)).toEqual({
      [CT]: { invert: false },
      [PT]: { colormap: { name: 'hsv', opacity: 0.6 }, voiRange: { lower: 0, upper: 5 } },
    });
  });

  it('reads every display set of a native viewport, not only the source binding', () => {
    const native = makeNativeViewport({
      [CT]: { voiRange: { lower: 10, upper: 20 } },
      [PT]: { colormap: { name: 'hsv', opacity: 0.6 } },
    });

    expect(captureLutProperties(getViewportAdapter(native), [CT, PT])).toEqual({
      [CT]: { voiRange: { lower: 10, upper: 20 } },
      [PT]: { colormap: { name: 'hsv', opacity: 0.6 } },
    });
  });
});

describe('LUT presentation round trips', () => {
  it('stack -> volume -> stack keeps invert and a window the user set', () => {
    const legacy = new LegacyViewportBackend(service);
    const stack = makeStackViewport({ invert: true, voiRange: { lower: 0, upper: 80 } });

    const fromStack = captureLutProperties(getViewportAdapter(stack), [CT]);
    const volume = makeVolumeViewport({ [ctVolumeId]: {} });
    legacy.setLutPresentation(volume, toPresentation(fromStack), [CT]);

    expect(volume.setProperties).toHaveBeenCalledWith(
      { invert: true, voiRange: { lower: 0, upper: 80 } },
      ctVolumeId
    );

    /** What the volume reports back once inverted: the user's window and the "X Ray" ramp */
    const invertedVolume = makeVolumeViewport({
      [ctVolumeId]: {
        invert: true,
        voiRange: { lower: 0, upper: 80 },
        colormap: { name: 'X Ray', opacity: 1, threshold: null },
        slabThickness: undefined,
      },
    });
    const fromVolume = captureLutProperties(getViewportAdapter(invertedVolume), [CT], noDefaultVOI);
    const nextStack = makeStackViewport();
    legacy.setLutPresentation(nextStack, toPresentation(fromVolume), [CT]);

    expect(nextStack.setProperties).toHaveBeenCalledWith({
      invert: true,
      voiRange: { lower: 0, upper: 80 },
    });
  });

  it("volume -> stack gives the stack none of the volume's computed or default values", () => {
    const legacy = new LegacyViewportBackend(service);
    /** What a volume reports when nobody changed it: its default window, unnamed ramp, 0s */
    const volume = makeVolumeViewport({
      [ctVolumeId]: {
        invert: false,
        voiRange: { lower: 100, upper: 300 },
        colormap: { opacity: 1, threshold: null },
        sharpening: 0,
        smoothing: 0,
      },
    });
    const fromVolume = captureLutProperties(getViewportAdapter(volume), [CT], () => ({
      lower: 100,
      upper: 300,
    }));
    const stack = makeStackViewport();
    legacy.setLutPresentation(stack, toPresentation(fromVolume), [CT]);

    expect(stack.setProperties).toHaveBeenCalledWith({ invert: false });
  });

  it('volume -> stack keeps useVOILUTSequence off, and leaves out the VOI LUT function of the file', () => {
    const legacy = new LegacyViewportBackend(service);
    /** What a volume reports once the user turns the VOI LUT Sequence off */
    const volume = makeVolumeViewport({
      [ctVolumeId]: {
        invert: false,
        voiRange: { lower: 100, upper: 300 },
        VOILUTFunction: 'SIGMOID',
        voiLUTFunctionSetByUser: false,
        useVOILUTSequence: false,
        slabThickness: 5,
        sharpening: 0,
        smoothing: 0,
      },
    });
    const fromVolume = captureLutProperties(getViewportAdapter(volume), [CT], () => ({
      lower: 100,
      upper: 300,
    }));
    const stack = makeStackViewport();
    legacy.setLutPresentation(stack, toPresentation(fromVolume), [CT]);

    /** slabThickness is a volume key: StackViewport.setProperties ignores it */
    expect(stack.setProperties).toHaveBeenCalledWith({
      invert: false,
      useVOILUTSequence: false,
      slabThickness: 5,
    });
  });

  it('legacy fusion -> legacy fusion applies each display set to its own volume', () => {
    const legacy = new LegacyViewportBackend(service);
    const fusion = makeVolumeViewport({
      [ctVolumeId]: {
        invert: true,
        voiRange: { lower: 0, upper: 80 },
        colormap: { name: 'X Ray', opacity: 1, threshold: null },
      },
      [ptVolumeId]: {
        invert: true,
        voiRange: { lower: 0, upper: 5 },
        colormap: { name: 'hsv', opacity: 0.6 },
      },
    });
    const captured = captureLutProperties(getViewportAdapter(fusion), [CT, PT], noDefaultVOI);

    /** The volume ids embed the display set UID; the loader scheme may differ */
    const ptDynamicVolumeId = `cornerstoneStreamingDynamicImageVolume:${PT}`;
    const nextFusion = makeVolumeViewport({ [ctVolumeId]: {}, [ptDynamicVolumeId]: {} });
    legacy.setLutPresentation(nextFusion, toPresentation(captured), [CT, PT]);

    expect(nextFusion.setProperties).toHaveBeenCalledTimes(2);
    expect(nextFusion.setProperties).toHaveBeenCalledWith(
      { invert: true, voiRange: { lower: 0, upper: 80 } },
      ctVolumeId
    );
    expect(nextFusion.setProperties).toHaveBeenCalledWith(
      { invert: true, voiRange: { lower: 0, upper: 5 }, colormap: { name: 'hsv', opacity: 0.6 } },
      ptDynamicVolumeId
    );
  });

  it('native fusion -> native fusion restores each display set', () => {
    const next = new NextViewportBackend(service);
    const native = makeNativeViewport({
      [CT]: { invert: true },
      [PT]: { colormap: { name: 'hsv', opacity: 0.6 }, voiRange: { lower: 0, upper: 5 } },
    });

    const captured = captureLutProperties(getViewportAdapter(native), [CT, PT]);
    const nextNative = makeNativeViewport();
    next.setLutPresentation(nextNative, toPresentation(captured), [CT, PT]);

    expect(nextNative.setDisplaySetPresentation).toHaveBeenCalledWith(CT, { invert: true });
    expect(nextNative.setDisplaySetPresentation).toHaveBeenCalledWith(PT, {
      colormap: { name: 'hsv', opacity: 0.6 },
      voiRange: { lower: 0, upper: 5 },
    });
  });

  it('applies nothing for a display set with no saved appearance', () => {
    const legacy = new LegacyViewportBackend(service);
    const stack = makeStackViewport();
    legacy.setLutPresentation(stack, toPresentation({ [PT]: { invert: true } }), [CT]);
    legacy.setLutPresentation(stack, undefined, [CT]);

    expect(stack.setProperties).not.toHaveBeenCalled();
  });
});
