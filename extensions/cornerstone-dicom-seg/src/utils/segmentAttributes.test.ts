import {
  asEditedSegment,
  getLoadedVoxels,
  readSegmentAttributes,
  SEG_SEGMENT_ATTRIBUTES,
  SEG_SEGMENT_VOXELS,
  withSegmentAttributes,
} from './segmentAttributes';

const liver = {
  SegmentNumber: 300,
  SegmentLabel: 'Liver',
  RecommendedDisplayCIELabValue: [1, 2, 3],
  SegmentDescription: 'Whole liver',
  SegmentAlgorithmType: 'AUTOMATIC',
  SegmentAlgorithmName: 'TotalSegmentator',
  SegmentedPropertyCategoryCodeSequence: [
    { CodeValue: '123037004', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Anatomical Structure' },
  ],
  SegmentedPropertyTypeCodeSequence: [
    {
      CodeValue: '10200004',
      CodingSchemeDesignator: 'SCT',
      CodeMeaning: 'Liver',
      SegmentedPropertyTypeModifierCodeSequence: [
        { CodeValue: '7771000', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Left' },
      ],
    },
  ],
  AnatomicRegionSequence: [
    { CodeValue: '818981001', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Abdomen' },
  ],
  TrackingID: 'liver-1',
  TrackingUID: '1.2.3.4.5',
  _vrMap: { SegmentNumber: 'US' },
  '00091001': 'private',
  rgba: [255, 0, 0, 255],
};

describe('SEG segment attributes', () => {
  it('keeps every standard attribute but the number and the label', () => {
    const attributes = readSegmentAttributes(liver);

    expect(Object.keys(attributes).sort()).toEqual([
      'AnatomicRegionSequence',
      'RecommendedDisplayCIELabValue',
      'SegmentAlgorithmName',
      'SegmentAlgorithmType',
      'SegmentDescription',
      'SegmentedPropertyCategoryCodeSequence',
      'SegmentedPropertyTypeCodeSequence',
      'TrackingID',
      'TrackingUID',
    ]);
    expect(attributes.SegmentedPropertyTypeCodeSequence).toEqual(
      liver.SegmentedPropertyTypeCodeSequence
    );
    // A copy: the loaded SEG is not shared with the segment.
    expect(attributes.AnatomicRegionSequence).not.toBe(liver.AnatomicRegionSequence);
  });

  it('writes a loaded segment with its attributes, and its own number, label and color', () => {
    const made = {
      SegmentNumber: '300',
      SegmentLabel: 'Renamed',
      RecommendedDisplayCIELabValue: [9, 9, 9],
      SegmentAlgorithmType: 'MANUAL',
      SegmentAlgorithmName: 'OHIF Brush',
      SegmentedPropertyCategoryCodeSequence: { CodeValue: 'T-D0050', CodeMeaning: 'Tissue' },
      SegmentedPropertyTypeCodeSequence: { CodeValue: 'T-D0050', CodeMeaning: 'Tissue' },
    };
    const segment = { cachedStats: { [SEG_SEGMENT_ATTRIBUTES]: readSegmentAttributes(liver) } };

    const written = withSegmentAttributes(made, segment);

    expect(written).toEqual({
      SegmentNumber: '300',
      SegmentLabel: 'Renamed',
      RecommendedDisplayCIELabValue: [9, 9, 9],
      SegmentDescription: 'Whole liver',
      SegmentAlgorithmType: 'AUTOMATIC',
      SegmentAlgorithmName: 'TotalSegmentator',
      SegmentedPropertyCategoryCodeSequence: liver.SegmentedPropertyCategoryCodeSequence,
      SegmentedPropertyTypeCodeSequence: liver.SegmentedPropertyTypeCodeSequence,
      AnatomicRegionSequence: liver.AnatomicRegionSequence,
      TrackingID: 'liver-1',
      TrackingUID: '1.2.3.4.5',
    });
    // A segment that was not loaded from a SEG keeps the made item.
    expect(withSegmentAttributes(made, { cachedStats: {} })).toBe(made);
  });

  it.each(['AUTOMATIC', 'SEMIAUTOMATIC'])(
    'preserves an unknown %s algorithm without attributing the work to the viewer',
    type => {
      const segment = { cachedStats: { [SEG_SEGMENT_ATTRIBUTES]: { SegmentAlgorithmType: type } } };
      const result = withSegmentAttributes(
        { SegmentNumber: '1', SegmentAlgorithmType: 'MANUAL', SegmentAlgorithmName: 'OHIF Brush' },
        segment
      );
      expect(result.SegmentAlgorithmType).toBe(type);
      expect(result.SegmentAlgorithmName).toBe('Unspecified');
    }
  );

  it('writes no algorithm name for a manual segment whose SEG named none', () => {
    const segment = {
      cachedStats: {
        [SEG_SEGMENT_ATTRIBUTES]: readSegmentAttributes({ SegmentAlgorithmType: 'MANUAL' }),
      },
    };
    expect(
      withSegmentAttributes(
        { SegmentNumber: '1', SegmentAlgorithmType: 'MANUAL', SegmentAlgorithmName: 'OHIF Brush' },
        segment
      )
    ).toEqual({ SegmentNumber: '1', SegmentAlgorithmType: 'MANUAL' });
  });

  it('writes an edited AUTOMATIC segment as SEMIAUTOMATIC with its algorithm, and leaves other types', () => {
    const automatic = { ...liver, SegmentAlgorithmType: 'automatic' };

    expect(asEditedSegment(automatic)).toEqual({
      ...automatic,
      SegmentAlgorithmType: 'SEMIAUTOMATIC',
    });
    for (const SegmentAlgorithmType of ['SEMIAUTOMATIC', 'MANUAL', undefined]) {
      const item = { SegmentAlgorithmType, SegmentAlgorithmName: 'Tool' };
      expect(asEditedSegment(item)).toBe(item);
    }
  });

  it('reads the digest of the voxels a segment was loaded with, and nothing for another segment', () => {
    expect(getLoadedVoxels({ cachedStats: { [SEG_SEGMENT_VOXELS]: '3:a:b' } })).toBe('3:a:b');
    expect(getLoadedVoxels({ cachedStats: { [SEG_SEGMENT_VOXELS]: 3 } })).toBeUndefined();
    expect(getLoadedVoxels({ cachedStats: {} })).toBeUndefined();
    expect(getLoadedVoxels(undefined)).toBeUndefined();
  });
});
