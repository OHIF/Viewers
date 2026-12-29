import {
  createLabelLookup,
  indexSegments,
  getFrameSegmentNumber,
  planSegmentLabels,
  relabelFrame,
  relabelSegMetadata,
} from './segmentNumbers';

const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

describe('SEG segment numbers', () => {
  const getDeclaredSegmentNumbers = (instance: Record<string, unknown>) =>
    indexSegments(instance, true).segmentNumbers;
  it('reserves zero only for padding and rejects ambiguous backgrounds', () => {
    const instance = {
      SegmentSequence: [{ SegmentNumber: 0 }, { SegmentNumber: 1 }, { SegmentNumber: 3 }],
    };
    expect(indexSegments(instance, true)).toMatchObject({
      zeroIndex: 2,
      segmentNumbers: [0, 1, 3],
    });
    expect(indexSegments({ ...instance, PixelPaddingValue: 1 }, true)).toMatchObject({
      zeroIndex: 1,
      segmentNumbers: [0, 3],
    });
    expect(() => indexSegments(instance, false)).toThrow('invalid SegmentNumber 0');
    expect(() => indexSegments({ ...instance, PixelPaddingValue: -1 }, true)).toThrow(
      'invalid PixelPaddingValue'
    );
    const [map] = planSegmentLabels([0, 3], { contiguous: false });
    const lookup = createLabelLookup([0, 3], map, 1);
    expect(Array.from(relabelFrame([0, 1, 3], lookup))).toEqual([1, 0, 2]);
  });
  it('reads the declared numbers, ascending, without the background', () => {
    expect(
      getDeclaredSegmentNumbers({
        PixelPaddingValue: 0,
        SegmentSequence: [{ SegmentNumber: 300 }, { SegmentNumber: 0 }, { SegmentNumber: [7] }],
      })
    ).toEqual([7, 300]);
    expect(getDeclaredSegmentNumbers({ SegmentSequence: { SegmentNumber: 1 } })).toEqual([1]);
  });

  it('refuses a SEG whose numbers would lose a segment', () => {
    expect(() =>
      getDeclaredSegmentNumbers({ SegmentSequence: [{ SegmentNumber: 2 }, { SegmentNumber: 2 }] })
    ).toThrow('two segments numbered 2');
    expect(() =>
      getDeclaredSegmentNumbers({ SegmentSequence: [{ SegmentNumber: 70000 }] })
    ).toThrow('invalid SegmentNumber 70000');
    expect(() => getDeclaredSegmentNumbers({ SegmentSequence: [{}] })).toThrow(
      'invalid SegmentNumber'
    );
  });

  it('reads the segment of a frame from its own identification, else the shared one', () => {
    const instance = {
      SharedFunctionalGroupsSequence: [
        { SegmentIdentificationSequence: { ReferencedSegmentNumber: 4 } },
      ],
      PerFrameFunctionalGroupsSequence: [
        { SegmentIdentificationSequence: [{ ReferencedSegmentNumber: [9] }] },
        {},
      ],
    };
    expect(getFrameSegmentNumber(instance, 0)).toBe(9);
    expect(getFrameSegmentNumber(instance, 1)).toBe(4);
    expect(getFrameSegmentNumber({}, 0)).toBeUndefined();
  });
});

describe('planSegmentLabels', () => {
  it('reads segments under their own numbers when they fit', () => {
    expect(planSegmentLabels([1, 5, 255], { contiguous: false })).toEqual([
      new Map([
        [1, 1],
        [5, 5],
        [255, 255],
      ]),
    ]);
    expect(planSegmentLabels([1, 2, 3], { contiguous: true })).toEqual([
      new Map([
        [1, 1],
        [2, 2],
        [3, 3],
      ]),
    ]);
  });

  it('labels a number above 255, and a sparse BINARY number, by its rank', () => {
    expect(planSegmentLabels([1, 2, 300], { contiguous: false })).toEqual([
      new Map([
        [1, 1],
        [2, 2],
        [300, 3],
      ]),
    ]);
    // The 6.0 adapter reads overlapping BINARY segments as 1 to their count.
    expect(planSegmentLabels([1, 5], { contiguous: true })).toEqual([
      new Map([
        [1, 1],
        [5, 2],
      ]),
    ]);
  });

  it('supports the full segment number range in reads of at most 255', () => {
    const reads = planSegmentLabels(range(1, 600), { contiguous: false });
    expect(reads.map(read => read.size)).toEqual([255, 255, 90]);
    expect(reads[1].get(256)).toBe(1);
    expect(reads[2].get(600)).toBe(90);

    const full = planSegmentLabels(range(1, 65535), { contiguous: false });
    expect(full).toHaveLength(257);
    expect(full[256].get(65535)).toBe(255);
  });
});

describe('relabelSegMetadata', () => {
  it('numbers the segments of a read with their labels, and leaves the SEG unchanged', () => {
    const instance = {
      SOPInstanceUID: '1.2.3',
      SegmentSequence: [
        { SegmentNumber: 1, SegmentLabel: 'Liver' },
        { SegmentNumber: 300, SegmentLabel: 'Lesion' },
        { SegmentNumber: 700, SegmentLabel: 'Other read' },
      ],
      SharedFunctionalGroupsSequence: { PixelMeasuresSequence: {} },
      PerFrameFunctionalGroupsSequence: [
        { SegmentIdentificationSequence: { ReferencedSegmentNumber: 300 }, Other: 1 },
        { SegmentIdentificationSequence: [{ ReferencedSegmentNumber: 700 }] },
        { SegmentIdentificationSequence: { ReferencedSegmentNumber: 999 } },
      ],
    };
    const before = JSON.stringify(instance);

    const copy = relabelSegMetadata(
      instance,
      new Map([
        [1, 1],
        [300, 2],
      ])
    );

    expect(copy.SOPInstanceUID).toBe('1.2.3');
    expect(copy.SegmentSequence).toEqual([
      { SegmentNumber: 1, SegmentLabel: 'Liver' },
      { SegmentNumber: 2, SegmentLabel: 'Lesion' },
    ]);
    expect(copy.PerFrameFunctionalGroupsSequence).toEqual([
      { SegmentIdentificationSequence: { ReferencedSegmentNumber: 2 }, Other: 1 },
      // A segment of another read, or an undeclared one, is read by no read.
      { SegmentIdentificationSequence: { ReferencedSegmentNumber: 0 } },
      { SegmentIdentificationSequence: { ReferencedSegmentNumber: 0 } },
    ]);
    expect(copy.SharedFunctionalGroupsSequence).toBe(instance.SharedFunctionalGroupsSequence);
    expect(JSON.stringify(instance)).toBe(before);
  });
});

describe('relabelFrame', () => {
  it('writes the label of each voxel value, 0 for another read, and reports undeclared values', () => {
    const lookup = createLabelLookup(
      [1, 300, 700],
      new Map([
        [1, 1],
        [300, 2],
      ])
    );
    const undeclared = new Set<number>();

    const labels = relabelFrame(new Uint16Array([0, 1, 300, 700, 44, 65535]), lookup, undeclared);

    expect(Array.from(labels)).toEqual([0, 1, 2, 0, 0, 0]);
    expect(labels).toBeInstanceOf(Uint8Array);
    expect([...undeclared]).toEqual([44, 65535]);
  });
});
