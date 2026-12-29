import { buildLabelmapExport, getLayerLabelMaps, type ExportCache } from './labelmapExport';
import { SEG_SEGMENT_ATTRIBUTES } from './segmentAttributes';

type Image = { referencedImageId?: string; pixels: number[] };

function cacheOf(
  images: Record<string, Image>,
  volumes: Record<string, unknown> = {}
): ExportCache {
  return {
    getImage: imageId => {
      const image = images[imageId];
      return (
        image && {
          imageId,
          referencedImageId: image.referencedImageId,
          rows: 1,
          columns: image.pixels.length,
          getPixelData: () => new Uint8Array(image.pixels),
        }
      );
    },
    getVolume: volumeId => volumes[volumeId] as never,
  };
}

const segmentation = (Labelmap: Record<string, unknown>, segments: number[]) =>
  ({
    segmentationId: 'seg',
    segments: Object.fromEntries(segments.map(index => [index, { segmentIndex: index }])),
    representationData: { Labelmap },
  }) as never;

describe('SEG export of the layers of a labelmap', () => {
  it('maps each label value to its bound segment, a segment without a binding to its own index', () => {
    const maps = getLayerLabelMaps(
      {
        primaryLabelmapId: 'primary',
        labelmaps: { primary: { labelmapId: 'primary' }, extra: { labelmapId: 'extra' } } as never,
        segmentBindings: { 300: { labelmapId: 'primary', labelValue: 5 } },
      },
      { 1: {}, 300: {} }
    );

    expect(maps.get('primary')).toEqual({ 1: 1, 5: 300 });
    expect(maps.get('extra')).toEqual({});
  });

  it('references for each frame the exact image it was drawn on, a 4D phase or a volume layer included', () => {
    const exported = buildLabelmapExport(
      segmentation(
        {
          primaryLabelmapId: 'phase2',
          labelmaps: {
            // Frames drawn on the second dimension group of a 4D series.
            phase2: {
              labelmapId: 'phase2',
              imageIds: ['lm:a', 'lm:b'],
              referencedImageIds: ['t1:s1', 't1:s2'],
            },
            // A layer kept as a volume, over the same images.
            private: { labelmapId: 'private', volumeId: 'labelmap-volume' },
          },
          segmentBindings: {
            1: { labelmapId: 'phase2', labelValue: 1 },
            2: { labelmapId: 'private', labelValue: 1 },
          },
        },
        [1, 2]
      ),
      [],
      cacheOf(
        {
          'lm:a': { referencedImageId: 't1:s1', pixels: [0, 1] },
          'lm:b': { referencedImageId: 't1:s2', pixels: [0, 0] },
          'vol:0': { referencedImageId: 't1:s2', pixels: [1, 0] },
          'vol:1': { referencedImageId: 't1:s3', pixels: [1, 1] },
        },
        { 'labelmap-volume': { imageIds: ['vol:0', 'vol:1'] } }
      )
    );

    expect(exported.referencedImageIds).toEqual(['t1:s1', 't1:s2', 't1:s3']);
    expect(exported.nonEmptyFrameIndices).toEqual([0, 1, 2]);
    // The frames of a layer sit at the index of their source image.
    const present = (index: number) =>
      Array.from(exported.labelmaps3D[index].labelmaps2D, frame => !!frame);
    expect(present(0)).toEqual([true]);
    expect(present(1)).toEqual([false, true, true]);
    expect(exported.labelmaps3D[1].labelToSegmentIndex).toEqual({ 1: 2 });
    expect(exported.layersOverlap).toBe(false);
  });

  it('finds layers that overlap, leaves out unbound labels, and refuses a frame with no source image', () => {
    const overlapping = buildLabelmapExport(
      segmentation(
        {
          primaryLabelmapId: 'a',
          labelmaps: {
            a: { labelmapId: 'a', imageIds: ['a:0'], referencedImageIds: ['ct:0'] },
            b: { labelmapId: 'b', imageIds: ['b:0'], referencedImageIds: ['ct:0'] },
          },
          segmentBindings: {
            1: { labelmapId: 'a', labelValue: 1 },
            2: { labelmapId: 'b', labelValue: 1 },
          },
        },
        [1, 2]
      ),
      [],
      cacheOf({ 'a:0': { pixels: [1, 9] }, 'b:0': { pixels: [1, 0] } })
    );

    expect(overlapping.layersOverlap).toBe(true);
    expect(overlapping.unboundLabels.get('a')).toEqual([9]);
    expect(overlapping.labelmaps3D[0].labelToSegmentIndex).toEqual({ 1: 1, 9: 0 });

    expect(() =>
      buildLabelmapExport(
        segmentation({ imageIds: ['a:0'] }, [1]),
        [],
        cacheOf({ 'a:0': { pixels: [1] } })
      )
    ).toThrow('names no source image');
  });

  it('writes a loaded segment with the coded attributes it was loaded with', () => {
    const loaded = segmentation(
      {
        primaryLabelmapId: 'a',
        labelmaps: { a: { labelmapId: 'a', imageIds: ['a:0'], referencedImageIds: ['ct:0'] } },
        segmentBindings: { 1: { labelmapId: 'a', labelValue: 1 } },
      },
      [1, 2]
    ) as { segments: Record<number, Record<string, unknown>> };
    const liverType = [
      { CodeValue: '10200004', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Liver' },
    ];
    loaded.segments[1].cachedStats = {
      [SEG_SEGMENT_ATTRIBUTES]: { SegmentedPropertyTypeCodeSequence: liverType, TrackingID: 'a' },
    };
    const tissue = { CodeValue: 'T-D0050', CodeMeaning: 'Tissue' };
    const made = (number: number) => ({
      SegmentNumber: String(number),
      SegmentLabel: `Segment ${number}`,
      SegmentedPropertyTypeCodeSequence: tissue,
    });

    const exported = buildLabelmapExport(
      loaded as never,
      [undefined, made(1), made(2)],
      cacheOf({ 'a:0': { pixels: [1, 0] } })
    );

    const [, first, second] = exported.labelmaps3D[0].metadata as Record<string, unknown>[];
    expect(first).toEqual({
      SegmentNumber: '1',
      SegmentLabel: 'Segment 1',
      SegmentedPropertyTypeCodeSequence: liverType,
      TrackingID: 'a',
    });
    // A segment made in the viewer keeps the made item.
    expect(second).toEqual(made(2));
  });
});
