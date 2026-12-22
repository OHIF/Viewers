import { metaData } from '@cornerstonejs/core';

import { createImageIdLookup } from './contourImageReferences';
import { contourKey, copyDicomAttributes } from './rtStructProvenance';

describe('contourKey', () => {
  const square: number[][] = [
    [0, 0, 2],
    [2, 0, 2],
    [2, 2, 2],
    [0, 2, 2],
  ];

  it('keys a closed contour alike from any vertex and either way round', () => {
    const key = contourKey(square, true);
    const rotated = [...square.slice(2), ...square.slice(0, 2)];
    expect(contourKey(rotated, true)).toBe(key);
    expect(contourKey([...square].reverse(), true)).toBe(key);
    expect(contourKey([...rotated].reverse(), true)).toBe(key);
    // A repeated closing point is not a vertex of its own.
    expect(contourKey([...square, square[0]], true)).toBe(key);
  });

  it('keys an open contour by its order, and apart from a closed one', () => {
    const key = contourKey(square, false);
    expect(contourKey([...square].reverse(), false)).not.toBe(key);
    // In the order a closed key reads it: only being closed tells them apart.
    const canonical = [square[0], square[3], square[2], square[1]];
    expect(contourKey(canonical, true)).not.toBe(contourKey(canonical, false));
  });

  it('tells a moved point apart, and not -0 from 0', () => {
    const key = contourKey(square, true);
    expect(
      contourKey(
        square.map(([x, y, z]) => [x, y, z === 2 ? 2.0001 : z]),
        true
      )
    ).not.toBe(key);
    expect(
      contourKey(
        square.map(([x, y, z]) => [x || -0, y, z]),
        true
      )
    ).toBe(key);
  });
});

describe('copyDicomAttributes', () => {
  it('copies standard attributes, nested sequences included, and nothing else', () => {
    const item = {
      _vrMap: {},
      ROIGenerationAlgorithm: 'AUTOMATIC',
      ROIInterpreter: [{ Alphabetic: 'Doe^Jane' }],
      RTROIIdentificationCodeSequence: {
        CodeValue: '1',
        CodingSchemeDesignator: 'SCT',
        CodeMeaning: 'x',
        _vrMap: {},
      },
      ContourData: { BulkDataURI: 'http://example/bulk' },
      '3773:MIM Software Inc.': 'private',
      notAKeyword: 1,
    };
    const copy = copyDicomAttributes(item, ['ROIGenerationAlgorithm']);

    expect(copy).toEqual({
      ROIInterpreter: [{ Alphabetic: 'Doe^Jane' }],
      RTROIIdentificationCodeSequence: [
        { CodeValue: '1', CodingSchemeDesignator: 'SCT', CodeMeaning: 'x' },
      ],
    });
    expect(copy.ROIInterpreter).not.toBe(item.ROIInterpreter);
  });
});

describe('createImageIdLookup', () => {
  const frames = {
    'mf:1': { sopInstanceUID: '1.2.3', sopClassUID: '1.2', frameNumber: 1, numberOfFrames: 2 },
    'mf:2': { sopInstanceUID: '1.2.3', sopClassUID: '1.2', frameNumber: 2, numberOfFrames: 2 },
    'sf:1': { sopInstanceUID: '1.2.4', sopClassUID: '1.2', frameNumber: 1, numberOfFrames: 1 },
  };
  const provider = (type: string, imageId: string) =>
    type === 'frameModule' ? frames[imageId] : undefined;

  beforeAll(() => metaData.addProvider(provider, 20000));
  afterAll(() => metaData.removeProvider(provider));

  it('finds the image of a single-frame instance, and of one frame of a multi-frame one', () => {
    const { imageIdOf } = createImageIdLookup(Object.keys(frames));

    expect(imageIdOf({ ReferencedSOPInstanceUID: '1.2.4' })).toBe('sf:1');
    expect(imageIdOf({ ReferencedSOPInstanceUID: '1.2.3', ReferencedFrameNumber: 2 })).toBe('mf:2');
    expect(imageIdOf({ ReferencedSOPInstanceUID: '1.2.3', ReferencedFrameNumber: ['1'] })).toBe(
      'mf:1'
    );
  });

  it('names no image for a multi-frame instance without one frame, or an unknown instance', () => {
    const { imageIdOf } = createImageIdLookup(Object.keys(frames));

    expect(imageIdOf({ ReferencedSOPInstanceUID: '1.2.3' })).toBeUndefined();
    expect(
      imageIdOf({ ReferencedSOPInstanceUID: '1.2.3', ReferencedFrameNumber: [1, 2] })
    ).toBeUndefined();
    expect(imageIdOf({ ReferencedSOPInstanceUID: '1.2.9' })).toBeUndefined();
  });
});
