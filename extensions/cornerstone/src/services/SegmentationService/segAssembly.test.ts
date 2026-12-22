import {
  buildSEGLabelmapData,
  buildSEGSegments,
  firstSegmentedReferencedImageId,
  layerId,
  type SegLabelmapImage,
} from './segAssembly';

function frame(
  imageId: string,
  values: number[],
  Type: Uint8ArrayConstructor | Uint16ArrayConstructor = Uint8Array
): SegLabelmapImage {
  const data = Type.from(values);
  return {
    imageId,
    referencedImageId: imageId.replace('label', 'ref'),
    voxelManager: { getScalarData: () => data, getWritableScalarData: () => data },
  };
}

const refs = ['ref-0', 'ref-1'];

describe('buildSEGLabelmapData', () => {
  it('keeps a SEG without overlap as one stack of frames', () => {
    const group = [frame('label-0', [0, 1]), frame('label-1', [2, 0])];

    const data = buildSEGLabelmapData({
      segmentationId: 'seg',
      labelMapImages: [group],
      overlappingSegments: false,
      referencedImageIds: refs,
      segmentIndices: [1, 2],
    });

    expect(data).toEqual({ imageIds: ['label-0', 'label-1'], referencedImageIds: refs });
  });

  it('keeps each overlap group as its own layer bound by the stored labels', () => {
    const groupA = [frame('a-0', [1, 1, 0]), frame('a-1', [0, 3, 0])];
    const groupB = [frame('b-0', [2, 2, 0]), frame('b-1', [0, 0, 0])];

    const data = buildSEGLabelmapData({
      segmentationId: 'seg',
      labelMapImages: [groupA, groupB],
      overlappingSegments: true,
      referencedImageIds: refs,
      segmentIndices: [1, 2, 3],
    });

    expect(data.primaryLabelmapId).toBe(layerId('seg', 0));
    expect(data.labelmaps).toEqual({
      [layerId('seg', 0)]: {
        labelmapId: layerId('seg', 0),
        storageKind: 'stack',
        imageIds: ['a-0', 'a-1'],
        referencedImageIds: refs,
      },
      [layerId('seg', 1)]: {
        labelmapId: layerId('seg', 1),
        storageKind: 'stack',
        imageIds: ['b-0', 'b-1'],
        referencedImageIds: refs,
      },
    });
    expect(data.segmentBindings).toEqual({
      1: { labelmapId: layerId('seg', 0), labelValue: 1 },
      3: { labelmapId: layerId('seg', 0), labelValue: 3 },
      2: { labelmapId: layerId('seg', 1), labelValue: 2 },
    });
    // No flattened frame list: each layer holds its own frames.
    expect(data.imageIds).toBeUndefined();
  });

  it('reads labels above 255 as stored, without narrowing them', () => {
    const groupA = [frame('a-0', [300, 0], Uint16Array), frame('a-1', [0, 0], Uint16Array)];
    const groupB = [frame('b-0', [256, 300 - 256], Uint16Array), frame('b-1', [0, 0], Uint16Array)];

    const data = buildSEGLabelmapData({
      segmentationId: 'seg',
      labelMapImages: [groupA, groupB],
      overlappingSegments: true,
      referencedImageIds: refs,
      segmentIndices: [44, 256, 300],
    });

    expect(data.segmentBindings).toEqual({
      300: { labelmapId: layerId('seg', 0), labelValue: 300 },
      256: { labelmapId: layerId('seg', 1), labelValue: 256 },
      44: { labelmapId: layerId('seg', 1), labelValue: 44 },
    });
  });

  it('binds only the segments the SEG declares', () => {
    const groupA = [frame('a-0', [1, 0]), frame('a-1', [0, 0])];
    const groupB = [frame('b-0', [9, 0]), frame('b-1', [0, 0])];

    const data = buildSEGLabelmapData({
      segmentationId: 'seg',
      labelMapImages: [groupA, groupB],
      overlappingSegments: true,
      referencedImageIds: refs,
      segmentIndices: [1],
    });

    expect(Object.keys(data.segmentBindings)).toEqual(['1']);
  });

  it('refuses a segment that appears in two overlap groups', () => {
    const groupA = [frame('a-0', [1, 0]), frame('a-1', [0, 0])];
    const groupB = [frame('b-0', [0, 1]), frame('b-1', [0, 0])];

    expect(() =>
      buildSEGLabelmapData({
        segmentationId: 'seg',
        labelMapImages: [groupA, groupB],
        overlappingSegments: true,
        referencedImageIds: refs,
        segmentIndices: [1],
      })
    ).toThrow('segment 1 is in two overlap groups');
  });

  it('refuses a group whose frames do not match the referenced images', () => {
    expect(() =>
      buildSEGLabelmapData({
        segmentationId: 'seg',
        labelMapImages: [[frame('a-0', [1])]],
        referencedImageIds: refs,
        segmentIndices: [1],
      })
    ).toThrow('1 frames for 2 referenced images');
  });

  it('refuses a SEG without frames', () => {
    expect(() =>
      buildSEGLabelmapData({
        segmentationId: 'seg',
        labelMapImages: [[]],
        referencedImageIds: refs,
        segmentIndices: [],
      })
    ).toThrow('no labelmap frames');
  });

  it('binds each segment to its label when the voxels hold labels, a segment with no voxel included', () => {
    // One read: segment 300 under label 2, segment 7 under label 3 and empty.
    const data = buildSEGLabelmapData({
      segmentationId: 'seg',
      labelMapImages: [[frame('a-0', [1, 2]), frame('a-1', [0, 2])]],
      overlappingSegments: false,
      referencedImageIds: refs,
      segmentIndices: [1, 7, 300],
      segmentNumberOfLabel: [{ 1: 1, 2: 300, 3: 7 }],
    });

    expect(data.primaryLabelmapId).toBe(layerId('seg', 0));
    expect(data.labelmaps[layerId('seg', 0)].imageIds).toEqual(['a-0', 'a-1']);
    expect(data.segmentBindings).toEqual({
      1: { labelmapId: layerId('seg', 0), labelValue: 1 },
      300: { labelmapId: layerId('seg', 0), labelValue: 2 },
      7: { labelmapId: layerId('seg', 0), labelValue: 3 },
    });
  });

  it('keeps the layers of each read and of each overlap group with their own labels', () => {
    const firstRead = { 1: 1, 2: 2, 3: 255 };
    const data = buildSEGLabelmapData({
      segmentationId: 'seg',
      labelMapImages: [
        // The overlap groups of the first read share its labels.
        [frame('a-0', [1, 0]), frame('a-1', [0, 0])],
        [frame('b-0', [2, 0]), frame('b-1', [0, 0])],
        // The second read: segment 256 under label 1.
        [frame('c-0', [1, 1]), frame('c-1', [0, 0])],
      ],
      overlappingSegments: true,
      referencedImageIds: refs,
      segmentIndices: [1, 2, 255, 256],
      segmentNumberOfLabel: [firstRead, firstRead, { 1: 256 }],
    });

    expect(data.segmentBindings).toEqual({
      1: { labelmapId: layerId('seg', 0), labelValue: 1 },
      2: { labelmapId: layerId('seg', 1), labelValue: 2 },
      // No voxel: in the first layer of its read.
      255: { labelmapId: layerId('seg', 0), labelValue: 3 },
      256: { labelmapId: layerId('seg', 2), labelValue: 1 },
    });
  });

  it('refuses label tables that do not match the groups', () => {
    expect(() =>
      buildSEGLabelmapData({
        segmentationId: 'seg',
        labelMapImages: [[frame('a-0', [1]), frame('a-1', [0])]],
        referencedImageIds: refs,
        segmentIndices: [1],
        segmentNumberOfLabel: [],
      })
    ).toThrow('0 label tables for 1 labelmap groups');
  });
});

describe('buildSEGSegments', () => {
  const segmentLabel = (index: number) => `Segment ${index}`;

  it('keeps every declared segment, its stored color and its description', () => {
    const segments = buildSEGSegments({
      segmentsInfo: [
        null,
        {
          SegmentNumber: '1',
          SegmentLabel: 'Liver',
          rgba: [255, 0, 0, 255],
          SegmentAlgorithmType: 'MANUAL',
          SegmentedPropertyCategoryCodeSequence: { CodeMeaning: 'Tissue' },
          SegmentedPropertyTypeCodeSequence: { CodeMeaning: 'Organ' },
        },
        { SegmentNumber: 300, rgba: [0, 0, 255, 255] },
      ],
      centroids: new Map([[1, { image: { x: 1, y: 2, z: 3 }, world: { x: 4, y: 5, z: 6 } }]]),
      modifiedTime: '20261221',
      segmentLabel,
    });

    expect(Object.keys(segments)).toEqual(['1', '300']);
    expect(segments[1]).toEqual({
      segmentIndex: 1,
      label: 'Liver',
      locked: false,
      color: [255, 0, 0, 255],
      cachedStats: {
        center: { image: [1, 2, 3], world: [4, 5, 6] },
        modifiedTime: '20261221',
        category: 'Tissue',
        type: 'Organ',
        algorithmType: 'MANUAL',
        algorithmName: undefined,
      },
    });
    expect(segments[300].label).toBe('Segment 300');
    expect(segments[300].color).toEqual([0, 0, 255, 255]);
    // Cornerstone keeps the selected segment on the segmentation, never on a row.
    expect('active' in segments[1]).toBe(false);
  });

  it('keeps what the reader keeps with a segment in its cachedStats', () => {
    const attributes = { TrackingID: 'liver-1' };
    const segments = buildSEGSegments({
      segmentsInfo: [null, { SegmentNumber: 1, cachedStats: { attributes } }],
      segmentLabel,
    });

    expect(segments[1].cachedStats.attributes).toBe(attributes);
    expect(segments[1].cachedStats.center).toBeDefined();
  });

  it('refuses an invalid segment number', () => {
    expect(() =>
      buildSEGSegments({ segmentsInfo: [null, { SegmentNumber: 0 }], segmentLabel })
    ).toThrow('Invalid SEG SegmentNumber');
  });
});

describe('firstSegmentedReferencedImageId', () => {
  it('finds the first referenced image with a label in any group', () => {
    const groupA = [frame('label-0', [0, 0]), frame('label-1', [0, 0])];
    const groupB = [frame('label-0', [0, 0]), frame('label-1', [0, 7])];
    expect(firstSegmentedReferencedImageId([groupA, groupB], refs)).toBe('ref-1');
    expect(firstSegmentedReferencedImageId([groupA], refs)).toBeNull();
  });
});
