import {
  getDisplaySetReferences,
  getInstanceReferences,
  referencesOfSeries,
  resolveReferencedDisplaySets,
} from './displaySetReferences';

const sops = (...uids: string[]) =>
  uids.map(ReferencedSOPInstanceUID => ({ ReferencedSOPInstanceUID }));

describe('getInstanceReferences', () => {
  it('merges the references of one series from every sequence', () => {
    expect(
      getInstanceReferences({
        ReferencedSeriesSequence: [
          { SeriesInstanceUID: 's1', ReferencedInstanceSequence: sops('a', 'b') },
          // A presentation state names its images in ReferencedImageSequence.
          { SeriesInstanceUID: 's1', ReferencedImageSequence: sops('b', 'c') },
        ],
        StudiesContainingOtherReferencedInstancesSequence: {
          StudyInstanceUID: 'other-study',
          ReferencedSeriesSequence: { SeriesInstanceUID: 's2' },
        },
      })
    ).toEqual([
      { SeriesInstanceUID: 's1', SOPInstanceUIDs: ['a', 'b', 'c'] },
      { SeriesInstanceUID: 's2', SOPInstanceUIDs: [] },
    ]);
  });

  it('reads the contour images of an RTSTRUCT and the evidence of an SR, not other evidence', () => {
    expect(
      getInstanceReferences({
        ReferencedFrameOfReferenceSequence: [
          {
            RTReferencedStudySequence: [
              {
                RTReferencedSeriesSequence: [
                  { SeriesInstanceUID: ['ct'], ContourImageSequence: sops('ct-1') },
                ],
              },
            ],
          },
        ],
        CurrentRequestedProcedureEvidenceSequence: [
          {
            ReferencedSeriesSequence: [
              { SeriesInstanceUID: 'mr', ReferencedSOPSequence: sops('mr-1') },
            ],
          },
        ],
        PertinentOtherEvidenceSequence: [
          { ReferencedSeriesSequence: [{ SeriesInstanceUID: 'pt' }] },
        ],
      })
    ).toEqual([
      { SeriesInstanceUID: 'ct', SOPInstanceUIDs: ['ct-1'] },
      { SeriesInstanceUID: 'mr', SOPInstanceUIDs: ['mr-1'] },
    ]);
  });

  it('gives nothing for an instance with no references', () => {
    expect(getInstanceReferences(undefined)).toEqual([]);
    expect(getInstanceReferences({ ReferencedSeriesSequence: [{}] })).toEqual([]);
  });
});

describe('getDisplaySetReferences', () => {
  it('reads the instance that the display set shows, else every instance', () => {
    const shown = { ReferencedSeriesSequence: { SeriesInstanceUID: 'a' } };
    const other = { ReferencedSeriesSequence: { SeriesInstanceUID: 'b' } };
    expect(
      getDisplaySetReferences({ instance: shown, instances: [other, shown] } as never).map(
        reference => reference.SeriesInstanceUID
      )
    ).toEqual(['a']);
    expect(
      getDisplaySetReferences({ instances: [other, shown] } as never).map(
        reference => reference.SeriesInstanceUID
      )
    ).toEqual(['b', 'a']);
  });
});

describe('catalog series references', () => {
  const resolve = (
    references: Parameters<typeof referencesOfSeries>[0],
    rows: AppTypes.DisplaySet[]
  ) => {
    const result = resolveReferencedDisplaySets(
      {} as AppTypes.DisplaySet,
      referencesOfSeries(references),
      rows
    );
    return {
      displaySetIds: result.displaySets.map(row => row.displaySetInstanceUID),
      ambiguous: result.ambiguous.length > 0,
    };
  };
  const displaySet = (displaySetInstanceUID: string, ...sopInstanceUIDs: string[]) =>
    ({
      displaySetInstanceUID,
      SeriesInstanceUID: 's',
      instances: sopInstanceUIDs.map(SOPInstanceUID => ({ SOPInstanceUID })),
    }) as never;
  const volume = displaySet('volume', 'a', 'b');
  const scout = displaySet('scout', 'c');
  const copy = displaySet('copy', 'b');

  it('names the display sets that hold the referenced instances, once each', () => {
    expect(
      resolve([{ SeriesInstanceUID: 's', SOPInstanceUIDs: ['a', 'b', 'c'] }], [volume, scout])
    ).toEqual({ displaySetIds: ['volume', 'scout'], ambiguous: false });
  });

  it('names no display set for an instance that two display sets hold', () => {
    expect(resolve([{ SeriesInstanceUID: 's', SOPInstanceUIDs: ['b'] }], [volume, copy])).toEqual({
      displaySetIds: [],
      ambiguous: true,
    });
  });

  it('names the one display set of a whole series, and none of a split series', () => {
    expect(resolve([{ SeriesInstanceUID: 's', SOPInstanceUIDs: [] }], [volume])).toEqual({
      displaySetIds: ['volume'],
      ambiguous: false,
    });
    expect(resolve([{ SeriesInstanceUID: 's', SOPInstanceUIDs: [] }], [volume, scout])).toEqual({
      displaySetIds: [],
      ambiguous: true,
    });
  });

  it('names nothing for a series that has no display set yet', () => {
    expect(resolve([{ SeriesInstanceUID: 's', SOPInstanceUIDs: ['a'] }], [])).toEqual({
      displaySetIds: [],
      ambiguous: false,
    });
  });
});
