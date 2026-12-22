/**
 * The service against the real Cornerstone 6 segmentation and annotation
 * stores. Only OHIF services are stand-ins; no viewport is mounted.
 */
import { cache, imageLoader, metaData, type Types as csTypes } from '@cornerstonejs/core';
import {
  annotation,
  collections,
  Enums as csToolsEnums,
  segmentation,
  unload,
  type Types as cstTypes,
} from '@cornerstonejs/tools';

import SegmentationService from './SegmentationService';

const FRAME_OF_REFERENCE = 'FOR-1';
const ROWS = 4;
const COLUMNS = 4;
const refs = ['ref:0', 'ref:1', 'ref:2'];

let unique = 0;
const nextId = (prefix: string) => `${prefix}-${++unique}`;

function planeProvider(type: string, imageId: string) {
  if (typeof imageId !== 'string' || !imageId.startsWith('ref:')) {
    return undefined;
  }
  const index = Number(imageId.split(':')[1]);
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: ROWS,
        columns: COLUMNS,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, index],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        sliceThickness: 1,
        frameOfReferenceUID: FRAME_OF_REFERENCE,
      };
    case 'generalSeriesModule':
      return { modality: 'CT', seriesInstanceUID: 'ct-series' };
    case 'imagePixelModule':
      return {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 0,
        photometricInterpretation: 'MONOCHROME2',
      };
    case 'instance':
      return { SOPInstanceUID: `sop-${index}` };
    default:
      return undefined;
  }
}

/** Labelmap frames as the SEG adapter delivers them, one group per overlap layer. */
function labelGroup(values: number[][]): csTypes.IImage[] {
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(refs);
  frames.forEach((frame, index) => {
    const data = frame.voxelManager.getWritableScalarData() as Uint8Array;
    data.set(values[index] ?? []);
  });
  return frames;
}

function frameData(imageId: string): Uint8Array | Uint16Array {
  return cache.getImage(imageId).voxelManager.getWritableScalarData() as Uint8Array | Uint16Array;
}

const ctDisplaySet = {
  displaySetInstanceUID: 'ct-1',
  imageIds: refs,
  FrameOfReferenceUID: FRAME_OF_REFERENCE,
  SeriesNumber: 1,
  SeriesDescription: 'CT',
  Modality: 'CT',
};

function segDisplaySet({ overlapping = false } = {}) {
  const displaySetInstanceUID = nextId('seg-ds');
  const groups = overlapping
    ? [
        labelGroup([
          [1, 1],
          [0, 3],
        ]),
        labelGroup([
          [2, 2],
          [0, 0],
        ]),
      ]
    : [
        labelGroup([
          [1, 0, 2],
          [0, 2],
        ]),
      ];
  return {
    displaySetInstanceUID,
    referencedDisplaySetInstanceUID: 'ct-1',
    SeriesDescription: 'Organs',
    SeriesNumber: 2,
    SeriesDate: '20261221',
    Modality: 'SEG',
    SOPInstanceUID: `${displaySetInstanceUID}-sop`,
    SeriesInstanceUID: `${displaySetInstanceUID}-series`,
    StudyInstanceUID: 'study-1',
    predecessorImageId: `wadors:${displaySetInstanceUID}`,
    labelMapImages: groups,
    overlappingSegments: overlapping,
    segMetadata: {
      data: [
        null,
        { SegmentNumber: 1, SegmentLabel: 'Liver', rgba: [200, 0, 0, 255] },
        { SegmentNumber: 2, SegmentLabel: 'Kidney', rgba: [0, 200, 0, 255] },
        { SegmentNumber: 3, SegmentLabel: 'Lesion', rgba: [0, 0, 200, 255] },
      ],
    },
  };
}

function lengthRecord(annotationUID: string): cstTypes.Annotation {
  return {
    annotationUID,
    metadata: {
      toolName: 'Length',
      FrameOfReferenceUID: FRAME_OF_REFERENCE,
      referencedImageId: 'ref:1',
    },
    data: {
      label: 'Original',
      handles: {
        points: [
          [0, 0, 1],
          [2, 2, 1],
        ],
      },
      cachedStats: {},
    },
  } as cstTypes.Annotation;
}

let service: SegmentationService;

beforeAll(() => {
  metaData.addProvider(planeProvider, 10000);
});

beforeEach(() => {
  const servicesManager = {
    services: {
      displaySetService: {
        getDisplaySetByUID: (uid: string) => (uid === 'ct-1' ? ctDisplaySet : undefined),
      },
      cornerstoneViewportService: { getCornerstoneViewport: () => undefined },
    },
  } as unknown as AppTypes.ServicesManager;
  service = new SegmentationService({ servicesManager });
  service.onModeEnter();
});

afterEach(() => {
  service.removeAllSegmentations();
  service.destroy();
  annotation.state.removeAllAnnotations();
});

describe('import ownership during publication', () => {
  it.each(['SEG', 'RTSTRUCT'])('makes a %s releasable from its added event', async modality => {
    const owner = {};
    const added = jest.fn(({ segmentationId }) => ({
      original: service.getImport(segmentationId)?.Modality,
      released: service.releaseImport(segmentationId, owner),
      present: !!service.getSegmentation(segmentationId),
    }));
    const { unsubscribe } = service.subscribe(service.EVENTS.SEGMENTATION_ADDED, added);
    const id =
      modality === 'SEG'
        ? await service.createSegmentationForSEGDisplaySet(segDisplaySet(), { owner })
        : await service.createSegmentationForRTDisplaySet(rtDisplaySet(), { owner });
    unsubscribe();
    expect(added).toHaveReturnedWith({ original: modality, released: true, present: false });
    expect(service.getImport(id)).toBeUndefined();
    expect(service.getSegmentation(id)).toBeUndefined();
  });
});

describe('SEG import', () => {
  it('registers a SEG read-only in its own collection, sourced from the referenced display set', async () => {
    const seg = segDisplaySet();
    const id = await service.createSegmentationForSEGDisplaySet(seg);

    const stored = segmentation.state.getSegmentation(id);
    expect(id).toBe(seg.displaySetInstanceUID);
    expect(stored.collectionId).toBe(seg.displaySetInstanceUID);
    expect(stored.source).toEqual({
      displaySetId: 'ct-1',
      FrameOfReferenceUID: FRAME_OF_REFERENCE,
    });
    expect(stored.predecessorImageId).toBe(seg.predecessorImageId);
    expect(stored.label).toBe('Organs');
    expect(stored.segments[1]).toMatchObject({ label: 'Liver', color: [200, 0, 0, 255] });
    expect(segmentation.get(id).isReadOnly).toBe(true);
    // Subscribers find the segmentation in Cornerstone when loading completes.
    expect(seg).not.toHaveProperty('images');
    expect(seg).not.toHaveProperty('imageIds');
    expect(seg).toHaveProperty('firstSegmentedSliceImageId', 'ref:0');
    expect(service.getImport(id)).toEqual({
      segmentationId: id,
      collectionId: seg.displaySetInstanceUID,
      Modality: 'SEG',
      displaySetInstanceUID: seg.displaySetInstanceUID,
      referencedDisplaySetInstanceUID: 'ct-1',
      StudyInstanceUID: 'study-1',
      SeriesInstanceUID: seg.SeriesInstanceUID,
      SOPInstanceUID: seg.SOPInstanceUID,
    });
  });

  it('keeps each overlap group of a SEG as its own editable layer', async () => {
    const seg = segDisplaySet({ overlapping: true });
    const [groupA, groupB] = seg.labelMapImages;

    const id = await service.createSegmentationForSEGDisplaySet(seg);

    const labelmap = segmentation.state.getSegmentation(id).representationData.Labelmap;
    const layers = Object.values(labelmap.labelmaps);
    expect(layers.map(layer => layer.imageIds)).toEqual([
      groupA.map(frame => frame.imageId),
      groupB.map(frame => frame.imageId),
    ]);
    const layerOf = (index: number) =>
      labelmap.labelmaps[labelmap.segmentBindings[index].labelmapId];
    expect(layerOf(1)).toBe(layerOf(3));
    expect(layerOf(2)).not.toBe(layerOf(1));
    expect(labelmap.segmentBindings[2].labelValue).toBe(2);
  });

  it('keeps the loaded segmentation when the same SEG loads again', async () => {
    const seg = segDisplaySet();
    const id = await service.createSegmentationForSEGDisplaySet(seg);
    const stored = service.getSegmentation(id);

    await expect(service.createSegmentationForSEGDisplaySet(seg)).resolves.toBe(id);
    expect(service.getSegmentation(id)).toBe(stored);
  });

  it('closes an import on remove, while a user delete is refused', async () => {
    const id = await service.createSegmentationForSEGDisplaySet(segDisplaySet());

    expect(segmentation.removeSegmentation(id)).toBe(false);
    expect(service.getSegmentation(id)).toBeDefined();

    expect(service.remove(id)).toBe(true);
    expect(service.getSegmentation(id)).toBeUndefined();
    expect(service.getImport(id)).toBeUndefined();
  });

  it('writes statistics to a read-only import and refuses data edits', async () => {
    const id = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
    const stats = { namedStats: { mean: { value: 4 } } };

    expect(service.setSegmentCachedStats(id, 1, stats)).toBe(true);
    expect(service.getSegmentation(id).segments[1].cachedStats).toEqual(stats);

    expect(service.setSegmentLabel(id, 1, 'Renamed')).toBe(false);
    expect(
      segmentation.updateSegmentations([{ segmentationId: id, payload: { label: 'Renamed' } }])
    ).toBe(false);
    expect(service.getSegmentation(id).label).toBe('Organs');
    expect(service.getSegmentation(id).segments[1].label).toBe('Liver');
  });

  it('gives a read-only segment a display color and keeps its stored color', async () => {
    const id = await service.createSegmentationForSEGDisplaySet(segDisplaySet());

    expect(service.setSegmentColor(undefined, id, 1, [1, 2, 3, 255])).toBe(true);

    expect(service.getSegmentation(id).segments[1].color).toEqual([200, 0, 0, 255]);
    expect(service.getSegmentColor(undefined, id, 1)).toEqual([1, 2, 3, 255]);
  });
});

describe('import owners and release', () => {
  const owned = (seg: ReturnType<typeof segDisplaySet>) =>
    seg.labelMapImages.flat().map(frame => frame.imageId);

  it('releases an import for its owner only, and keeps the copies made from it', async () => {
    const owner = {};
    const seg = segDisplaySet();
    const id = await service.createSegmentationForSEGDisplaySet(seg, { owner });
    const copyId = await service.createWorkingCopy(id);
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(copyId, undefined, 1);
    const copyFrames = segmentation.getLabelmapImageIds(copyId);
    const removed = jest.fn();
    service.subscribe(service.EVENTS.SEGMENTATION_REMOVED, removed);

    expect(service.isImportedBy(id, owner)).toBe(true);
    expect(service.isImportedBy(id, {})).toBe(false);
    expect(service.releaseImport(id, {})).toBe(false);
    expect(service.releaseImport(id, undefined as unknown as object)).toBe(false);
    expect(service.releaseImport(nextId('missing'), owner)).toBe(false);
    expect(service.isImportedBy(id, owner)).toBe(true);

    expect(service.releaseImport(id, owner)).toBe(true);

    expect(service.getSegmentation(id)).toBeUndefined();
    expect(service.getImport(id)).toBeUndefined();
    expect(service.isImportedBy(id, owner)).toBe(false);
    expect(collections.get(id)).toBeUndefined();
    owned(seg).forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
    expect(removed.mock.calls).toEqual([[{ segmentationId: id }]]);
    expect(service.getWorkingCopy(copyId)).toMatchObject({ dirty: true });
    copyFrames.forEach(frame => expect(cache.getImage(frame)).toBeDefined());
    expect(service.releaseImport(id, owner)).toBe(false);
  });

  it('does not release a segmentation that is not an import, nor one the user closed', async () => {
    const owner = {};
    const id = await service.createSegmentationForSEGDisplaySet(segDisplaySet(), { owner });
    expect(service.remove(id)).toBe(true);
    const created = await service.createLabelmapForDisplaySet(ctDisplaySet as never, {
      segmentationId: id,
    });

    expect(service.releaseImport(id, owner)).toBe(false);
    expect(service.getSegmentation(created)).toBeDefined();
  });

  it('never takes the import of another owner under the same id', async () => {
    const first = {};
    const second = {};
    const seg = segDisplaySet();
    const id = await service.createSegmentationForSEGDisplaySet(seg, { owner: first });
    const stored = service.getSegmentation(id);
    const again = { ...segDisplaySet(), displaySetInstanceUID: id };

    await expect(
      service.createSegmentationForSEGDisplaySet(again, { owner: second })
    ).rejects.toThrow(`Segmentation ${id} already exists`);
    service.releaseUnclaimedLabelmapImages(owned(again));

    expect(service.getSegmentation(id)).toBe(stored);
    expect(service.isImportedBy(id, first)).toBe(true);
    expect(service.isImportedBy(id, second)).toBe(false);
    owned(seg).forEach(frame => expect(cache.getImage(frame)).toBeDefined());
    // The owner that loaded it keeps it on a second load.
    await expect(service.createSegmentationForSEGDisplaySet(seg, { owner: first })).resolves.toBe(
      id
    );
    expect(service.getSegmentation(id)).toBe(stored);
  });

  it('keeps a collection that holds anything else', async () => {
    const owner = {};
    const collectionId = nextId('shared');
    const id = await service.createSegmentationForSEGDisplaySet(segDisplaySet(), {
      owner,
      collectionId,
    });
    const other = await service.createLabelmapForDisplaySet(ctDisplaySet as never, {
      collectionId,
    });

    expect(service.releaseImport(id, owner)).toBe(true);

    expect(service.getSegmentation(id)).toBeUndefined();
    expect(collections.get(collectionId)).toBeDefined();
    expect(service.getSegmentation(other)).toBeDefined();
  });

  it('releases a stale import that was unloaded while the service did not listen', async () => {
    const first = {};
    const seg = segDisplaySet();
    const id = await service.createSegmentationForSEGDisplaySet(seg, { owner: first });
    service.destroy();
    unload({ segmentationId: id });
    service.onModeEnter();

    // A later owner loads under the id: the frames left behind go first.
    const second = {};
    const later = { ...segDisplaySet(), displaySetInstanceUID: id };
    await service.createSegmentationForSEGDisplaySet(later, { owner: second });
    owned(seg).forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
    expect(service.isImportedBy(id, second)).toBe(true);

    // The release of the first owner comes late, and changes nothing.
    expect(service.releaseImport(id, first)).toBe(false);
    expect(service.isImportedBy(id, second)).toBe(true);
    owned(later).forEach(frame => expect(cache.getImage(frame)).toBeDefined());
  });

  it('releases the import of its owner after destroy, frames included', async () => {
    const owner = {};
    const seg = segDisplaySet();
    const id = await service.createSegmentationForSEGDisplaySet(seg, { owner });
    service.destroy();

    expect(service.releaseImport(id, owner)).toBe(true);

    expect(service.getSegmentation(id)).toBeUndefined();
    expect(service.getImport(id)).toBeUndefined();
    owned(seg).forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
  });
});

describe('editable label capacity', () => {
  it.each(['new', 'copy', 'dynamic'])('can grow a %s mask past 255 segments', async kind => {
    let id: string;
    if (kind === 'copy') {
      const sourceId = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
      id = await service.createWorkingCopy(sourceId);
    } else {
      const dynamic = kind === 'dynamic';
      const displaySet = {
        ...ctDisplaySet,
        isDynamicVolume: dynamic,
        dynamicVolumeInfo: {
          isDynamicVolume: dynamic,
          dimensionGroups: refs.map(imageId => [imageId]),
        },
      } as AppTypes.DisplaySet;
      const segments = Object.fromEntries(
        Array.from({ length: 255 }, (_, i) => [i + 1, { label: 'Segment ' + (i + 1) }])
      );
      id = await service.createLabelmapForDisplaySet(displaySet, {
        segments,
        dimensionGroupScope: dynamic ? 'each' : 'all',
      });
    }
    for (let i = service.getNextAvailableSegmentIndex(id); i <= 256; i++) {
      expect(service.addSegment(id, { active: false })).toBe(i);
    }
    const labelmap = service.getSegmentation(id).representationData.Labelmap;
    expect(labelmap.segmentBindings[256].labelValue).toBe(256);
    const [imageId] = segmentation.getLabelmapImageIds(id);
    const manager = cache.getImage(imageId).voxelManager;
    manager.setAtIndex(0, 256);
    expect(manager.getAtIndex(0)).toBe(256);
    expect(manager.getScalarData()[0]).toBe(256);
    if (kind === 'dynamic') {
      expect(manager.getWritableScalarData()).toBeUndefined();
    }
  });
});

describe('created segmentations', () => {
  it('creates an editable labelmap in the default collection with frames it owns', async () => {
    const id = await service.createLabelmapForDisplaySet(ctDisplaySet as never, {
      label: 'Tumor',
      segments: { 1: { label: 'Core' } },
      activeSegmentIndex: 1,
    });

    const stored = service.getSegmentation(id);
    expect(stored.collectionId).toBe('default');
    expect(stored.source).toEqual({
      displaySetId: 'ct-1',
      FrameOfReferenceUID: FRAME_OF_REFERENCE,
    });
    expect(stored.label).toBe('Tumor');
    expect(stored.labelIsGenerated).toBe(false);
    expect(stored.activeSegmentIndex).toBe(1);
    expect(stored.segments[1].label).toBe('Core');
    expect('active' in stored.segments[1]).toBe(false);
    expect(segmentation.get(id).isReadOnly).toBe(false);

    const frames = segmentation.getLabelmapImageIds(id);
    expect(frames).toHaveLength(refs.length);
    frames.forEach(frame => expect(cache.getImage(frame)).toBeDefined());

    expect(service.remove(id)).toBe(true);
    frames.forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
  });

  it('makes a single labelmap from the chosen dimension group and separate frames for each group', async () => {
    const dynamic = {
      ...ctDisplaySet,
      isDynamicVolume: true,
      dynamicVolumeInfo: { isDynamicVolume: true, dimensionGroups: refs.map(id => [id]) },
    } as AppTypes.DisplaySet;
    const single = await service.createLabelmapForDisplaySet(dynamic, {
      dimensionGroupScope: 'all',
      dimensionGroupNumber: 3,
    });
    const frames = segmentation.getLabelmapImageIds(single);
    expect(frames).toHaveLength(1);
    expect(cache.getImage(frames[0]).referencedImageId).toBe(refs[2]);
    const each = await service.createLabelmapForDisplaySet(dynamic, {
      dimensionGroupScope: 'each',
    });
    expect(
      segmentation.getLabelmapImageIds(each).map(id => cache.getImage(id).referencedImageId)
    ).toEqual(refs);
    await expect(
      service.createLabelmapForDisplaySet(dynamic, { dimensionGroupNumber: 0 })
    ).rejects.toThrow('no images');
  });

  it('creates an editable contour segmentation over a display set', async () => {
    const id = await service.createContourForDisplaySet(ctDisplaySet as never, {
      collectionId: 'reading-a',
    });

    const stored = service.getSegmentation(id);
    expect(stored.sourceRepresentation).toBe(csToolsEnums.SegmentationRepresentations.Contour);
    expect(stored.collectionId).toBe('reading-a');
    expect(stored.labelIsGenerated).toBe(true);
    expect(stored.segments[1].label).toBe('Segment 1');
    expect(segmentation.get(id).isReadOnly).toBe(false);
  });

  it('wraps to a free index for a sparse mask at the DICOM upper bound', async () => {
    const id = await service.createLabelmapForDisplaySet(ctDisplaySet as never, { label: 'S' });
    expect(service.addSegment(id, { segmentIndex: 65535 })).toBe(65535);
    expect(service.getNextAvailableSegmentIndex(id)).toBe(2);
    expect(service.addSegment(id)).toBe(2);
    for (const segmentIndex of [65536, -1, 2.5, NaN, Infinity]) {
      expect(() => service.addSegment(id, { segmentIndex })).toThrow(RangeError);
    }
    expect(Object.keys(service.getSegmentation(id).segments)).toEqual(['1', '2', '65535']);
  });

  it('releases only unclaimed frames after an interrupted import', async () => {
    const input = segDisplaySet();
    await service.createSegmentationForSEGDisplaySet(input);
    const imported = input.labelMapImages.flat().map(frame => frame.imageId);
    const abandoned = labelGroup([]).map(frame => frame.imageId);
    service.releaseUnclaimedLabelmapImages([...abandoned, ...imported, ...abandoned]);
    imported.forEach(id => expect(cache.getImage(id)).toBeDefined());
    abandoned.forEach(id => expect(cache.getImage(id)).toBeUndefined());
  });

  it('adds, labels, colors, locks and removes segments through Cornerstone', async () => {
    const id = await service.createLabelmapForDisplaySet(ctDisplaySet as never, { label: 'S' });

    const index = service.addSegment(id, { label: 'Second', color: [10, 20, 30, 255] });
    expect(index).toBe(2);
    expect(service.getSegmentation(id).activeSegmentIndex).toBe(2);
    expect(service.getSegmentation(id).segments[2]).toMatchObject({
      label: 'Second',
      color: [10, 20, 30, 255],
    });

    expect(service.setSegmentColor(undefined, id, 2, [1, 1, 1, 255])).toBe(true);
    expect(service.getSegmentation(id).segments[2].color).toEqual([1, 1, 1, 255]);

    expect(service.setSegmentLocked(id, 2, true)).toBe(true);
    expect(segmentation.get(id).segment(2).isLocked).toBe(true);
    expect(service.removeSegment(id, 2)).toBe(false);
    expect(service.toggleSegmentLocked(id, 2)).toBe(true);
    expect(service.removeSegment(id, 2)).toBe(true);
    expect(service.getSegmentation(id).segments[2]).toBeUndefined();
    expect(() => service.addSegment(id, { segmentIndex: 0 })).toThrow('reserved');
  });

  it('uses the supplied segment order and selected index on creation', async () => {
    const id = await service.createLabelmapForDisplaySet(ctDisplaySet as never, {
      segments: { 1: { label: 'A' }, 3: { label: 'B' } },
      activeSegmentIndex: 3,
    });
    const stored = service.getSegmentation(id);
    expect(stored.activeSegmentIndex).toBe(3);
    expect(Object.keys(stored.segments)).toEqual(['1', '3']);
  });
});

describe('segmentation working copies', () => {
  it('copies an import next to it with its own id, collection and frames', async () => {
    const seg = segDisplaySet({ overlapping: true });
    const sourceId = await service.createSegmentationForSEGDisplaySet(seg);
    const source = service.getSegmentation(sourceId);
    const sourceLabelmap = source.representationData.Labelmap;
    const changes: string[] = [];
    service.subscribe(service.EVENTS.WORKING_COPY_MODIFIED, ({ change }) => changes.push(change));

    const copyId = await service.createWorkingCopy(sourceId);

    const copy = service.getSegmentation(copyId);
    expect(copyId).not.toBe(sourceId);
    expect(copy.collectionId).toBe(copyId);
    expect(segmentation.get(copyId).isReadOnly).toBe(false);
    expect(copy.source).toEqual(source.source);
    expect(copy.predecessorImageId).toBe(source.predecessorImageId);
    expect(copy.segments[3]).toMatchObject({ label: 'Lesion', color: [0, 0, 200, 255] });
    expect(copy.segments[3].segmentUID).not.toBe(source.segments[3].segmentUID);

    // The same layers and label values, in frames of its own.
    const copyLabelmap = copy.representationData.Labelmap;
    const sourceLayers = Object.values(sourceLabelmap.labelmaps);
    const copyLayers = Object.values(copyLabelmap.labelmaps);
    expect(copyLayers).toHaveLength(sourceLayers.length);
    copyLayers.forEach((layer, i) => {
      expect(layer.referencedImageIds).toEqual(sourceLayers[i].referencedImageIds);
      layer.imageIds.forEach((imageId, frame) => {
        expect(imageId).not.toBe(sourceLayers[i].imageIds[frame]);
        expect(Array.from(frameData(imageId))).toEqual(
          Array.from(frameData(sourceLayers[i].imageIds[frame]))
        );
      });
    });
    for (const index of [1, 2, 3]) {
      expect(copyLabelmap.segmentBindings[index].labelValue).toBe(
        sourceLabelmap.segmentBindings[index].labelValue
      );
    }

    // Writing into the copy leaves the original alone.
    const copyFrame = copyLayers[0].imageIds[1];
    const sourceFrame = sourceLayers[0].imageIds[1];
    frameData(copyFrame)[0] = 1;
    expect(frameData(sourceFrame)[0]).toBe(0);

    // The original is intact and still listed.
    expect(service.getSegmentation(sourceId)).toBe(source);
    expect(segmentation.get(sourceId).isReadOnly).toBe(true);

    expect(service.getWorkingCopy(copyId)).toMatchObject({
      id: copyId,
      kind: 'segmentation',
      collectionId: copyId,
      dirty: false,
      provenance: {
        sourceId,
        sourceCollectionId: seg.displaySetInstanceUID,
        displaySetInstanceUID: seg.displaySetInstanceUID,
        SeriesInstanceUID: seg.SeriesInstanceUID,
        SOPInstanceUID: seg.SOPInstanceUID,
      },
    });
    expect(service.getWorkingCopies({ sourceId }).map(item => item.id)).toEqual([copyId]);
    expect(changes).toEqual(['created']);
  });

  it('tracks edits, selection and saves of a copy', async () => {
    const sourceId = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
    const copyId = await service.createWorkingCopy(sourceId, { label: 'Edited' });
    const { triggerSegmentationDataModified } = segmentation.triggerSegmentationEvents;

    // Selection and edits of the original do not make the copy dirty.
    service.setActiveSegment(copyId, 2);
    triggerSegmentationDataModified(sourceId);
    expect(service.getWorkingCopy(copyId).dirty).toBe(false);
    expect(service.hasUnsavedChanges()).toBe(false);

    triggerSegmentationDataModified(copyId, undefined, 1);
    expect(service.getWorkingCopy(copyId).dirty).toBe(true);
    expect(service.hasUnsavedChanges()).toBe(true);

    const saved = service.beginWorkingCopySave(copyId)({
      SOPInstanceUID: 'saved-sop',
      SeriesInstanceUID: 'saved-series',
      predecessorImageId: 'wadors:saved',
    });
    expect(saved.dirty).toBe(false);
    expect(service.hasUnsavedChanges()).toBe(false);
    expect(saved.saved).toMatchObject({
      SOPInstanceUID: 'saved-sop',
      SeriesInstanceUID: 'saved-series',
    });
    expect(service.getSegmentation(copyId).predecessorImageId).toBe('wadors:saved');

    // A renamed segment is an edit of the copy.
    expect(service.setSegmentLabel(copyId, 1, 'Left liver')).toBe(true);
    expect(service.getWorkingCopy(copyId).dirty).toBe(true);
  });

  it('builds the viewport display that keeps unrelated drawings and hides the original while editing', async () => {
    const seg = segDisplaySet();
    const sourceId = await service.createSegmentationForSEGDisplaySet(seg);
    const copyId = await service.createWorkingCopy(sourceId);

    expect(
      service.getWorkingCopyDisplay(copyId, {
        default: 'edit',
        [seg.displaySetInstanceUID]: 'view',
      })
    ).toEqual({
      collections: { default: 'edit', [seg.displaySetInstanceUID]: 'hide', [copyId]: 'edit' },
      activeSegmentationId: copyId,
    });
    expect(() => service.getWorkingCopyDisplay('missing')).toThrow('Unknown working copy');
  });

  it('discards a copy, its collection and its frames, and keeps the original', async () => {
    const sourceId = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
    const sourceFrames = segmentation.getLabelmapImageIds(sourceId);
    const copyId = await service.createWorkingCopy(sourceId);
    const copyFrames = segmentation.getLabelmapImageIds(copyId);

    expect(service.discardWorkingCopy(copyId)).toBe(true);

    expect(service.getSegmentation(copyId)).toBeUndefined();
    expect(service.getWorkingCopy(copyId)).toBeUndefined();
    expect(collections.get(copyId)).toBeUndefined();
    copyFrames.forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
    expect(service.getSegmentation(sourceId)).toBeDefined();
    sourceFrames.forEach(frame => expect(cache.getImage(frame)).toBeDefined());
    expect(service.discardWorkingCopy(copyId)).toBe(false);
  });

  it('discards the copy when it is removed', async () => {
    const sourceId = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
    const copyId = await service.createWorkingCopy(sourceId);

    expect(service.remove(copyId)).toBe(true);
    expect(service.getWorkingCopy(copyId)).toBeUndefined();
    expect(service.getSegmentation(sourceId)).toBeDefined();
  });

  it('forgets a copy that other code unloads, and releases its frames', async () => {
    const sourceId = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
    const copyId = await service.createWorkingCopy(sourceId);
    const copyFrames = segmentation.getLabelmapImageIds(copyId);

    segmentation.removeAllSegmentations();

    expect(service.getWorkingCopy(copyId)).toBeUndefined();
    copyFrames.forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
  });

  it('refuses to copy into an existing id and leaves nothing behind on failure', async () => {
    const sourceId = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
    await expect(service.createWorkingCopy(sourceId, { segmentationId: sourceId })).rejects.toThrow(
      'already exists'
    );
    await expect(service.createWorkingCopy('missing')).rejects.toThrow('Unknown segmentation');
    expect(service.getWorkingCopies()).toEqual([]);
  });
});

function rtDisplaySet() {
  const displaySetInstanceUID = nextId('rt-ds');
  const square = (z: number) =>
    [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ].map(([x, y]) => ({ x, y, z }));
  return {
    displaySetInstanceUID,
    referencedDisplaySetInstanceUID: 'ct-1',
    SeriesDescription: 'Plan',
    SeriesNumber: 3,
    SeriesDate: '20261221',
    Modality: 'RTSTRUCT',
    SOPInstanceUID: `${displaySetInstanceUID}-sop`,
    SeriesInstanceUID: `${displaySetInstanceUID}-series`,
    StudyInstanceUID: 'study-1',
    structureSet: {
      frameOfReferenceUID: FRAME_OF_REFERENCE,
      ReferencedSOPInstanceUIDsSet: new Set(['sop-1']),
      ROIContours: [
        {
          ROINumber: 1,
          ROIName: 'GTV',
          colorArray: [255, 0, 0],
          contourPoints: [{ points: square(1), type: 'CLOSED_PLANAR', numberOfPoints: 4 }],
        },
        {
          ROINumber: 2,
          ROIName: 'PTV',
          colorArray: [0, 0, 255],
          contourPoints: [
            { points: square(1), type: 'CLOSED_PLANAR', numberOfPoints: 4 },
            { points: square(2), type: 'CLOSED_PLANAR', numberOfPoints: 4 },
          ],
        },
      ],
    },
  };
}

function contourUIDs(segmentationId: string) {
  return segmentation.utilities.getAnnotationsUIDMapFromSegmentation(segmentationId) as Map<
    number,
    Set<string>
  >;
}

describe('RTSTRUCT import and contour working copies', () => {
  it('registers an RTSTRUCT read-only as contours in its own collection', async () => {
    const rt = rtDisplaySet();
    const id = await service.createSegmentationForRTDisplaySet(rt);

    const stored = service.getSegmentation(id);
    expect(stored.collectionId).toBe(rt.displaySetInstanceUID);
    expect(stored.sourceRepresentation).toBe(csToolsEnums.SegmentationRepresentations.Contour);
    expect(stored.source).toEqual({
      displaySetId: 'ct-1',
      FrameOfReferenceUID: FRAME_OF_REFERENCE,
    });
    expect(stored.segments[1]).toMatchObject({ label: 'GTV', color: [255, 0, 0] });
    expect(segmentation.get(id).isReadOnly).toBe(true);
    expect(rt).toHaveProperty('firstSegmentedSliceImageId', 'ref:1');
    expect(contourUIDs(id).get(2).size).toBe(2);
    expect(service.getImport(id)).toMatchObject({
      Modality: 'RTSTRUCT',
      collectionId: rt.displaySetInstanceUID,
    });
  });

  it('copies every contour of an RTSTRUCT into an editable copy and keeps the original', async () => {
    const rt = rtDisplaySet();
    const sourceId = await service.createSegmentationForRTDisplaySet(rt);
    const sourceUIDs = contourUIDs(sourceId);
    const sourceCenter = service.getSegmentation(sourceId).segments[2].cachedStats.center;

    const copyId = await service.createWorkingCopy(sourceId);

    const copyUIDs = contourUIDs(copyId);
    expect([...copyUIDs.keys()].sort()).toEqual([...sourceUIDs.keys()].sort());
    for (const [index, uids] of copyUIDs) {
      expect(uids.size).toBe(sourceUIDs.get(index).size);
      for (const uid of uids) {
        expect(sourceUIDs.get(index).has(uid)).toBe(false);
        const contour = annotation.state.getAnnotation(uid);
        expect(contour.collectionId).toBe(copyId);
        expect(contour.data.segmentation).toEqual({ segmentationId: copyId, segmentIndex: index });
      }
    }
    // The original keeps its contours, its protection and its collection.
    for (const [index, uids] of sourceUIDs) {
      for (const uid of uids) {
        expect(annotation.state.getAnnotation(uid).data.segmentation).toEqual({
          segmentationId: sourceId,
          segmentIndex: index,
        });
      }
    }
    expect(segmentation.get(sourceId).isReadOnly).toBe(true);
    expect(segmentation.get(copyId).isReadOnly).toBe(false);
    expect(service.getSegmentation(copyId).segments[2].cachedStats.center).toEqual(sourceCenter);
    expect(service.getWorkingCopy(copyId)).toMatchObject({
      dirty: false,
      provenance: { sourceId, displaySetInstanceUID: rt.displaySetInstanceUID },
    });
  });

  it('marks a contour copy dirty when one of its contours changes', async () => {
    const sourceId = await service.createSegmentationForRTDisplaySet(rtDisplaySet());
    const copyId = await service.createWorkingCopy(sourceId);
    const [copied] = contourUIDs(copyId).get(1);
    const [original] = contourUIDs(sourceId).get(1);

    annotation.state.triggerAnnotationModified(annotation.state.getAnnotation(original));
    expect(service.getWorkingCopy(copyId).dirty).toBe(false);

    annotation.state.triggerAnnotationModified(annotation.state.getAnnotation(copied));
    expect(service.getWorkingCopy(copyId).dirty).toBe(true);
  });

  it('discards a contour copy with its contours and keeps the original', async () => {
    const sourceId = await service.createSegmentationForRTDisplaySet(rtDisplaySet());
    const copyId = await service.createWorkingCopy(sourceId);
    const copied = [...contourUIDs(copyId).values()].flatMap(uids => [...uids]);

    expect(service.discardWorkingCopy(copyId)).toBe(true);

    copied.forEach(uid => expect(annotation.state.getAnnotation(uid)).toBeUndefined());
    expect(contourUIDs(sourceId).get(2).size).toBe(2);
  });
});

describe('annotation working copies', () => {
  function importReport() {
    const collectionId = nextId('sr');
    const uid = nextId('length');
    annotation.state.addAnnotations([lengthRecord(uid)], { collectionId, readOnly: true });
    return { collectionId, uid };
  }

  it('copies the measurements of a report under new UIDs and keeps the originals', () => {
    const { collectionId, uid } = importReport();

    const copy = service.createAnnotationWorkingCopy({ sourceCollectionId: collectionId });

    const copiedUid = copy.provenance.annotationUIDs[uid];
    expect(copiedUid).toBeDefined();
    expect(copiedUid).not.toBe(uid);
    const copied = annotation.state.getAnnotation(copiedUid);
    expect(copied.collectionId).toBe(copy.collectionId);
    expect(copied.data.label).toBe('Original');
    expect(annotation.get(copiedUid).isReadOnly).toBe(false);

    const original = annotation.state.getAnnotation(uid);
    expect(original.collectionId).toBe(collectionId);
    expect(annotation.get(uid).isReadOnly).toBe(true);
    expect(copy).toMatchObject({
      kind: 'annotation',
      dirty: false,
      provenance: { sourceId: collectionId, sourceCollectionId: collectionId },
    });
    expect(service.getWorkingCopyDisplay(copy.id)).toEqual({
      collections: { [copy.collectionId]: 'edit' },
      drawTo: copy.collectionId,
    });
  });

  it('marks an annotation copy dirty on an edit, not on new statistics', () => {
    const { collectionId, uid } = importReport();
    const copy = service.createAnnotationWorkingCopy({ sourceCollectionId: collectionId });
    const copiedUid = copy.provenance.annotationUIDs[uid];
    const record = annotation.state.getAnnotation(copiedUid);

    annotation.state.triggerAnnotationModified(
      record,
      undefined,
      csToolsEnums.ChangeTypes.StatsUpdated
    );
    expect(service.getWorkingCopy(copy.id).dirty).toBe(false);

    // An edit of the original is not an edit of the copy.
    annotation.state.triggerAnnotationModified(annotation.state.getAnnotation(uid));
    expect(service.getWorkingCopy(copy.id).dirty).toBe(false);

    expect(annotation.state.updateAnnotationData(copiedUid, { label: 'Edited' })).toBe(true);
    expect(service.getWorkingCopy(copy.id).dirty).toBe(true);
  });

  it('discards an annotation copy and keeps the report', () => {
    const { collectionId, uid } = importReport();
    const copy = service.createAnnotationWorkingCopy({ sourceCollectionId: collectionId });
    const copiedUid = copy.provenance.annotationUIDs[uid];

    expect(service.discardWorkingCopy(copy.id)).toBe(true);

    expect(annotation.state.getAnnotation(copiedUid)).toBeUndefined();
    expect(collections.get(copy.collectionId)).toBeUndefined();
    expect(annotation.state.getAnnotation(uid)).toBeDefined();
  });

  it('refuses an empty copy', () => {
    expect(() =>
      service.createAnnotationWorkingCopy({ sourceCollectionId: nextId('empty') })
    ).toThrow('needs annotations');
  });
});

describe('session cleanup', () => {
  it('releases segmentations, copies and owned frames at the end of a session', async () => {
    const createdId = await service.createLabelmapForDisplaySet(ctDisplaySet as never);
    const createdFrames = segmentation.getLabelmapImageIds(createdId);
    const sourceId = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
    const copyId = await service.createWorkingCopy(sourceId);
    const copyFrames = segmentation.getLabelmapImageIds(copyId);

    service.removeAllSegmentations();

    expect(service.getSegmentations()).toEqual([]);
    expect(service.getWorkingCopies()).toEqual([]);
    [...createdFrames, ...copyFrames].forEach(frame =>
      expect(cache.getImage(frame)).toBeUndefined()
    );
  });

  it('discards working copies and stops listening on destroy', async () => {
    const sourceId = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
    const copyId = await service.createWorkingCopy(sourceId);
    const removed = jest.fn();
    service.destroy();
    service.subscribe(service.EVENTS.SEGMENTATION_REMOVED, removed);

    expect(service.getSegmentation(copyId)).toBeUndefined();
    expect(service.getWorkingCopies()).toEqual([]);
    expect(service.getSegmentation(sourceId)).toBeDefined();

    segmentation.removeSegmentation(nextId('nothing'));
    service.remove(sourceId);
    expect(removed).not.toHaveBeenCalled();
  });
});

describe('without a mounted viewport', () => {
  it('answers viewport queries without throwing', async () => {
    const id = await service.createSegmentationForSEGDisplaySet(segDisplaySet());

    expect(service.getSegmentationRepresentations('vp-1')).toEqual([]);
    expect(service.getActiveSegmentation('vp-1')).toBeNull();
    expect(service.getActiveSegment('vp-1')).toBeUndefined();
    expect(service.setActiveSegmentation('vp-1', id)).toBe(false);
    expect(service.toggleSegmentVisibility('vp-1', id, 1)).toBe(false);
    expect(
      service.setStyle(
        { type: csToolsEnums.SegmentationRepresentations.Labelmap, viewportId: 'vp-1' },
        { fillAlpha: 0.2 }
      )
    ).toBe(false);
    await expect(
      service.addSegmentationRepresentation('vp-1', { segmentationId: id })
    ).resolves.toBeUndefined();
    expect(() => service.removeRepresentationsFromViewport('vp-1')).not.toThrow();
    expect(service.getViewportIdsWithSegmentation(id)).toEqual([]);
  });

  it('sets shared and application styles without a viewport', async () => {
    const id = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
    const { Labelmap } = csToolsEnums.SegmentationRepresentations;
    const styled = jest.fn();
    service.subscribe(service.EVENTS.SEGMENTATION_STYLE_MODIFIED, styled);

    expect(service.setStyle({ type: Labelmap, segmentationId: id }, { fillAlpha: 0.25 })).toBe(
      true
    );
    expect(service.getStyle({ type: Labelmap, segmentationId: id })).toMatchObject({
      fillAlpha: 0.25,
    });
    const inherited = service.getStyle({ type: Labelmap }).fillAlpha;
    expect(inherited).not.toBe(0.25);

    // Without merge the earlier choice at that level goes: fillAlpha is inherited again.
    expect(
      service.setStyle({ type: Labelmap, segmentationId: id }, { renderOutline: false }, false)
    ).toBe(true);
    expect(service.getStyle({ type: Labelmap, segmentationId: id })).toMatchObject({
      renderOutline: false,
      fillAlpha: inherited,
    });
    expect(styled).toHaveBeenCalledTimes(2);
  });
});
