import { retrievePart10 } from './derivedDisplaySets';
import {
  getImageDerivedReferences,
  isSourceDisplaySet,
  requireOneReferencedDisplaySet,
  resolveReferencedDisplaySets,
  resolveReferencedDisplaySetsCached,
} from './displaySetReferences';

type DisplaySet = AppTypes.DisplaySet;

function imageSet(
  displaySetInstanceUID: string,
  SeriesInstanceUID: string,
  sops: string[],
  extra: Record<string, unknown> = {}
): DisplaySet {
  return {
    displaySetInstanceUID,
    SeriesInstanceUID,
    StudyInstanceUID: 'study',
    instances: sops.map(SOPInstanceUID => ({ SOPInstanceUID, SeriesInstanceUID })),
    ...extra,
  } as unknown as DisplaySet;
}

const seg = (instance: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({
    displaySetInstanceUID: 'seg',
    SeriesInstanceUID: 'seg-series',
    instance,
    instances: [instance],
    isOverlayDisplaySet: true,
    handler: 'segmentation',
    load: () => Promise.resolve(),
    ...extra,
  }) as unknown as DisplaySet;

describe('getImageDerivedReferences', () => {
  it('reads ReferencedSeriesSequence, also as a dcmjs one-item object', () => {
    const references = getImageDerivedReferences({
      ReferencedSeriesSequence: {
        SeriesInstanceUID: 'ct',
        ReferencedInstanceSequence: [
          { ReferencedSOPInstanceUID: 'ct-1' },
          { ReferencedSOPInstanceUID: 'ct-2' },
        ],
      },
    });

    expect([...references.series.get('ct')]).toEqual(['ct-1', 'ct-2']);
    expect(references.instances.size).toBe(0);
  });

  it('reads the per-frame source images when the series names no instance', () => {
    const references = getImageDerivedReferences({
      ReferencedSeriesSequence: [{ SeriesInstanceUID: 'ct' }],
      PerFrameFunctionalGroupsSequence: [
        {
          DerivationImageSequence: {
            SourceImageSequence: { ReferencedSOPInstanceUID: 'mf', ReferencedFrameNumber: 3 },
          },
        },
      ],
    });

    expect(references.series.get('ct').size).toBe(0);
    expect([...references.instances]).toEqual(['mf']);
  });
});

describe('resolveReferencedDisplaySets', () => {
  it('names the part of a split series that holds the referenced instances, not the first part', () => {
    const localizer = imageSet('localizer', 'ct', ['ct-0']);
    const axial = imageSet('axial', 'ct', ['ct-1', 'ct-2', 'ct-3']);
    const derived = seg({
      ReferencedSeriesSequence: {
        SeriesInstanceUID: 'ct',
        ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: 'ct-2' }],
      },
    });

    const resolution = resolveReferencedDisplaySets(
      derived,
      getImageDerivedReferences(derived.instance as never),
      [localizer, axial, derived]
    );

    expect(resolution.displaySets).toEqual([axial]);
    expect(resolution.missing).toEqual([]);
  });

  it('selects the exact per-frame reference over a whole split series', () => {
    const derived = seg({
      ReferencedSeriesSequence: { SeriesInstanceUID: 'ct' },
      PerFrameFunctionalGroupsSequence: [
        {
          DerivationImageSequence: { SourceImageSequence: { ReferencedSOPInstanceUID: '2' } },
        },
      ],
    });
    const axial = imageSet('axial', 'ct', ['2']);
    const resolution = resolveReferencedDisplaySets(
      derived,
      getImageDerivedReferences(derived.instance as never),
      [imageSet('scout', 'ct', ['1']), axial]
    );
    expect(resolution.ambiguous).toEqual([]);
    expect(requireOneReferencedDisplaySet(resolution, 'SEG')).toBe(axial);
  });

  it('does not substitute a nearby series when the requested frame is missing', () => {
    const derived = seg({
      ReferencedSeriesSequence: { SeriesInstanceUID: 'ct' },
      SourceImageSequence: { ReferencedSOPInstanceUID: '2' },
    });
    const resolution = resolveReferencedDisplaySets(
      derived,
      getImageDerivedReferences(derived.instance as never),
      [imageSet('scout', 'ct', ['1']), imageSet('axial', 'other', ['2'])]
    );
    expect(resolution.displaySets).toEqual([]);
    expect(resolution.missing).toEqual(['instance 2']);
  });

  it('names no part of a split series that is referenced as a whole', () => {
    const derived = seg({ ReferencedSeriesSequence: { SeriesInstanceUID: 'ct' } });
    const resolution = resolveReferencedDisplaySets(
      derived,
      getImageDerivedReferences(derived.instance as never),
      [imageSet('a', 'ct', ['1']), imageSet('b', 'ct', ['2'])]
    );

    expect(resolution.displaySets).toEqual([]);
    expect(resolution.ambiguous).toEqual(['series ct']);
    expect(() => requireOneReferencedDisplaySet(resolution, 'The SEG')).toThrow(
      'more than one display set holds series ct'
    );
  });

  it('names the display set of a referenced multi-frame instance', () => {
    const enhanced = imageSet('enhanced', 'mr', ['mf']);
    const other = imageSet('other', 'mr', ['mf-2']);
    const derived = seg({
      ReferencedSeriesSequence: { SeriesInstanceUID: 'mr' },
      PerFrameFunctionalGroupsSequence: [
        {
          DerivationImageSequence: {
            SourceImageSequence: { ReferencedSOPInstanceUID: 'mf', ReferencedFrameNumber: 2 },
          },
        },
      ],
    });

    const resolution = resolveReferencedDisplaySets(
      derived,
      getImageDerivedReferences(derived.instance as never),
      [enhanced, other]
    );

    expect(resolution.displaySets).toEqual([enhanced]);
  });

  it('never names a key image stack, a derived display set or another data source', () => {
    const keyImages = imageSet('keys', 'ct', ['ct-1'], { isCompositeStack: true });
    const remote = imageSet('remote', 'ct', ['ct-1'], { dataSourceName: 'other' });
    const local = imageSet('local', 'ct', ['ct-1'], { dataSourceName: 'dicomweb' });
    const derived = seg(
      {
        ReferencedSeriesSequence: {
          SeriesInstanceUID: 'ct',
          ReferencedInstanceSequence: { ReferencedSOPInstanceUID: 'ct-1' },
        },
      },
      { dataSourceName: 'dicomweb' }
    );

    const resolution = resolveReferencedDisplaySets(
      derived,
      getImageDerivedReferences(derived.instance as never),
      [keyImages, remote, local, derived]
    );

    expect(resolution.displaySets).toEqual([local]);
    expect(isSourceDisplaySet(derived)).toBe(false);
  });

  it('refuses an object over two display sets, and one whose images are not loaded', () => {
    const a = imageSet('a', 'ct', ['1']);
    const b = imageSet('b', 'mr', ['2']);
    const derived = seg({
      ReferencedSeriesSequence: [
        { SeriesInstanceUID: 'ct', ReferencedInstanceSequence: { ReferencedSOPInstanceUID: '1' } },
        { SeriesInstanceUID: 'mr', ReferencedInstanceSequence: { ReferencedSOPInstanceUID: '2' } },
      ],
    });
    const references = getImageDerivedReferences(derived.instance as never);

    expect(() =>
      requireOneReferencedDisplaySet(
        resolveReferencedDisplaySets(derived, references, [a, b]),
        'The SEG'
      )
    ).toThrow('references images in 2 display sets');
    expect(() =>
      requireOneReferencedDisplaySet(
        resolveReferencedDisplaySets(derived, references, []),
        'The SEG'
      )
    ).toThrow('no display set holds instance 1');
  });

  it('does not accept a partial match or a stale display set with the same id and length', () => {
    const derived = seg({
      ReferencedSeriesSequence: {
        SeriesInstanceUID: 'ct',
        ReferencedInstanceSequence: [
          { ReferencedSOPInstanceUID: 'a' },
          { ReferencedSOPInstanceUID: 'b' },
        ],
      },
    });
    const references = getImageDerivedReferences(derived.instance as never);
    const first = imageSet('ct', 'ct', ['a', 'c']);
    const complete = imageSet('ct', 'ct', ['a', 'b']);
    expect(() =>
      requireOneReferencedDisplaySet(
        resolveReferencedDisplaySetsCached(derived, references, [first]),
        'SEG'
      )
    ).toThrow('no display set holds instance b');
    expect(
      requireOneReferencedDisplaySet(
        resolveReferencedDisplaySetsCached(derived, references, [complete]),
        'SEG'
      )
    ).toBe(complete);
  });

  it('answers again when a display set arrives or grows', () => {
    const derived = seg({
      ReferencedSeriesSequence: {
        SeriesInstanceUID: 'ct',
        ReferencedInstanceSequence: { ReferencedSOPInstanceUID: 'ct-9' },
      },
    });
    const references = getImageDerivedReferences(derived.instance as never);
    const ct = imageSet('ct', 'ct', ['ct-1']);
    const catalog = [ct];

    expect(resolveReferencedDisplaySetsCached(derived, references, catalog).displaySets).toEqual(
      []
    );
    ct.instances.push({ SOPInstanceUID: 'ct-9', SeriesInstanceUID: 'ct' } as never);
    expect(resolveReferencedDisplaySetsCached(derived, references, catalog).displaySets).toEqual([
      ct,
    ]);
  });
});

describe('retrievePart10', () => {
  const instance = { SOPInstanceUID: '1.2.3' } as DisplaySet['instance'];

  it('rejects missing methods, missing instances and invalid or empty results', async () => {
    const part10 = jest.fn();
    const source = { retrieve: { part10 } };
    await expect(retrievePart10({}, instance)).rejects.toThrow(/part 10/i);
    await expect(retrievePart10(source, undefined)).rejects.toThrow(/instance/i);
    expect(part10).not.toHaveBeenCalled();
    for (const value of [undefined, new ArrayBuffer(0), new Uint8Array(2), { byteLength: 8 }]) {
      part10.mockResolvedValueOnce(value);
      await expect(retrievePart10(source, instance)).rejects.toThrow(/part 10/i);
    }
  });

  it('does not start aborted reads or wait for a source that ignores cancellation', async () => {
    const controller = new AbortController();
    const part10 = jest.fn(() => new Promise<ArrayBuffer>(() => {}));
    const source = { retrieve: { part10 } };
    const pending = retrievePart10(source, instance, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(retrievePart10(source, instance, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(part10).toHaveBeenCalledTimes(1);
  });
});
