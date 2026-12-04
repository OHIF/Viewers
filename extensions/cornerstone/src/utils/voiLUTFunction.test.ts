import { Enums, metaData } from '@cornerstonejs/core';
import { legacyViewportOperations } from '../services/ViewportService/backends/LegacyViewportOperations';
import { nextViewportOperations } from '../services/ViewportService/backends/NextViewportOperations';
import {
  formatWindowLevel,
  getVOILUTFunction,
  getVOILUTLabel,
  getVOIStep,
  getWindowLevelReadout,
} from './voiLUTFunction';

describe('formatWindowLevel', () => {
  it.each([
    // [W, L, step, expected W, expected L]
    [401, 40.5, 1, '401', '40.5'], // CT: one input step moves L by 0.5
    [523.457, 61.228, 1, '523', '61'], // a drag gives fractions; integer data cannot show them
    [10.25, 3.125, 0.25, '10.25', '3.125'], // slope 0.25: L in steps of 0.125
    [5.0123, 2.50456, 0.00369, '5.012', '2.504'], // step 0.00369 rounds to 0.004, half to 0.002
    [0.12345, 0.0678, undefined, '0.1235', '0.0678'], // float data with no slope, or PT in SUV
    [5.0123, 3.00041, 2e-6, '5.0123', '3.00041'], // tiny step: keeps 6 decimals
    [400, 40, 0.3, '400', '40'], // an exact preset off the step grid stays exact
    [5, 2.5, 0.0003, '5', '2.5'], // a small-step preset off the step grid
  ])('W %s L %s with step %s reads W %s L %s', (w, l, step, width, center) => {
    expect(formatWindowLevel(w, l, step)).toEqual({ width, center });
  });
});

describe('getVOIStep', () => {
  const modules = {
    ct: { modalityLutModule: { rescaleSlope: 1 }, imagePixelModule: { bitsAllocated: 16 } },
    pt: {
      modalityLutModule: { rescaleSlope: 0.5 },
      imagePixelModule: { bitsAllocated: 16 },
      scalingModule: { suvbw: 0.002 },
      generalSeriesModule: { modality: 'PT' },
    },
    float: { imagePixelModule: { bitsAllocated: 32 } },
  };
  const data = [
    { displaySetInstanceUID: 'CT', imageIds: ['ct'] },
    { displaySetInstanceUID: 'PT', imageIds: ['pt'] },
    { displaySetInstanceUID: 'FLOAT', imageIds: ['float'] },
  ];

  beforeEach(() => {
    jest.spyOn(metaData, 'get').mockImplementation((type, imageId) => modules[imageId]?.[type]);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['PT', undefined], // the fusion readout uses the PT layer (SUV: no step), not data[0] (the CT)
    ['CT', 1],
    [undefined, 1], // no active layer: the first entry
    ['FLOAT', undefined],
  ])('layer %s has step %s', (uid, expected) => {
    expect(getVOIStep(data, uid)).toBe(expected);
  });
});

describe('getVOILUTLabel', () => {
  it.each([
    ['LINEAR', false, undefined],
    [undefined, false, undefined],
    ['LINEAR_EXACT', false, 'Exact'],
    ['SIGMOID', false, 'Sigmoid'],
    ['LINEAR', true, 'VOI LUT'],
  ])('labels %s (sequence %s) as %s', (VOILUTFunction, sequence, expected) => {
    expect(getVOILUTLabel(VOILUTFunction, sequence)).toBe(expected);
  });
});

describe('LINEAR_EXACT window level round trip', () => {
  it('sets W 400 / C 40 as -160..240 and reads it back as W 400 / C 40', () => {
    const setProperties = jest.fn();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const viewport: any = {
      id: 'legacy-stack',
      type: Enums.ViewportType.STACK,
      getProperties: () => ({ VOILUTFunction: 'LINEAR_EXACT' }),
      setProperties,
    };

    legacyViewportOperations.setWindowLevel(viewport, { windowWidth: 400, windowCenter: 40 });
    const { voiRange } = setProperties.mock.calls[0][0];

    expect(voiRange).toEqual({ lower: -160, upper: 240 });
    expect(getWindowLevelReadout(voiRange, getVOILUTFunction(viewport))).toEqual({
      windowWidth: 400,
      windowCenter: 40,
    });
  });

  it('reads the function of a native binding from getVOILUTState', () => {
    const setDisplaySetPresentation = jest.fn();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const viewport: any = {
      id: 'native-stack',
      setDisplaySets: jest.fn(),
      setViewState: jest.fn(),
      getSourceDataId: () => 'ds-1',
      getDisplaySetPresentation: () => ({}),
      getVOILUTState: () => ({ VOILUTFunction: 'LINEAR_EXACT', voiLUTSequenceApplied: false }),
      setDisplaySetPresentation,
    };

    nextViewportOperations.setWindowLevel(viewport, {
      windowWidth: 400,
      windowCenter: 40,
      displaySetInstanceUID: 'ds-1',
    });

    expect(setDisplaySetPresentation).toHaveBeenCalledWith('ds-1', {
      voiRange: { lower: -160, upper: 240 },
    });
  });
});
