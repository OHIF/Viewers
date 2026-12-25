/**
 * The service against the real Cornerstone 6 segmentation and annotation
 * stores. Only OHIF services are stand-ins; no viewport is mounted.
 */
import { cache, imageLoader, metaData, type Types as csTypes } from '@cornerstonejs/core';
import {
  annotation,
  collections,
  context,
  display,
  Enums as csToolsEnums,
  segmentation,
  setReadOnly,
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

/** Two dimension groups of three slices, as a 4D series lists them. */
const refs4D = [1, 2].map(group => [0, 1, 2].map(slice => `ref:${slice}:${group}`));

function planeProvider(type: string, imageId: string) {
  if (typeof imageId !== 'string' || !imageId.startsWith('ref:')) {
    return undefined;
  }
  const [index, group] = imageId.split(':').slice(1).map(Number);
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
    case 'TemporalPositionIdentifier':
      return group;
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

const { triggerSegmentationDataModified } = segmentation.triggerSegmentationEvents;

/** Writes a voxel of the primary layer and tells of it, as a brush does. */
function paint(segmentationId: string, slice = 1, voxel = 5, label = 1) {
  const imageId = segmentation.getLabelmapImageIds(segmentationId)[slice];
  cache.getImage(imageId).voxelManager.setAtIndex(voxel, label);
  triggerSegmentationDataModified(segmentationId, [slice], label);
}

function voxelsOf(segmentationId: string): number[][] {
  return segmentation
    .getLabelmapImageIds(segmentationId)
    .map(imageId => Array.from(cache.getImage(imageId).voxelManager.getScalarData()));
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

/** A display set row of a stored object, which loads and releases its import. */
const rowOf = ({
  StudyInstanceUID,
  SeriesInstanceUID,
  SOPInstanceUID,
}: ReturnType<typeof segDisplaySet>) => ({ StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID });

let service: SegmentationService;
let services: Record<string, unknown>;

/** What a viewport needs for Cornerstone's display settings. Nothing mounts or renders. */
const fakeViewport = (id: string) =>
  ({ id, renderingEngineId: 'engine', type: 'stack' }) as unknown as csTypes.IViewport;

beforeAll(() => {
  metaData.addProvider(planeProvider, 10000);
});

beforeEach(() => {
  services = {
    displaySetService: {
      getDisplaySetByUID: (uid: string) => (uid === 'ct-1' ? ctDisplaySet : undefined),
    },
    cornerstoneViewportService: { getCornerstoneViewport: () => undefined },
  };
  const servicesManager = { services } as unknown as AppTypes.ServicesManager;
  service = new SegmentationService({ servicesManager });
  service.onModeEnter();
});

afterEach(() => {
  jest.restoreAllMocks();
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

  it('closes a read-only import on remove, while a user delete is refused', async () => {
    const id = await service.createSegmentationForSEGDisplaySet(segDisplaySet());

    expect(segmentation.removeSegmentation(id)).toBe(false);
    expect(service.getSegmentation(id)).toBeDefined();

    // The grid hears first: a viewport that the SEG is open in would load it again.
    const forgetCollection = jest.fn(() => expect(service.getSegmentation(id)).toBeDefined());
    services.viewportGridService = { forgetCollection };
    expect(service.remove(id)).toBe(true);
    expect(forgetCollection.mock.calls).toEqual([[id]]);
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

  it('releases an import for its owner only', async () => {
    const owner = {};
    const seg = segDisplaySet();
    const id = await service.createSegmentationForSEGDisplaySet(seg, { owner });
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
    expect(service.releaseImport(id, owner)).toBe(false);
  });

  it('releases a loaded import without unsaved changes, locked or not', async () => {
    const owner = {};
    const id = await service.createSegmentationForSEGDisplaySet(segDisplaySet(), { owner });
    service.unlockSegmentation(id);
    service.setSegmentLocked(id, 1, true);

    expect(service.releaseImport(id, owner)).toBe(true);
    expect(service.getSegmentation(id)).toBeUndefined();
  });

  it('keeps unsaved changes when the row leaves, for the row of the same stored instance', async () => {
    const seg = segDisplaySet();
    const row = rowOf(seg);
    const id = await service.createSegmentationForSEGDisplaySet(seg, { owner: row });
    service.unlockSegmentation(id);
    paint(id);
    const edited = service.getSegmentation(id);

    expect(service.releaseImport(id, row)).toBe(false);

    expect(service.getSegmentation(id)).toBe(edited);
    expect(service.hasUnsavedChanges()).toBe(true);
    const otherInstance = { ...row, SOPInstanceUID: 'another-sop' };
    const otherArchive = { ...row, dataSourceName: 'archive-2' };
    for (const other of [otherInstance, otherArchive, {}]) {
      expect(service.isImportedBy(id, other)).toBe(false);
      expect(service.releaseImport(id, other)).toBe(false);
    }

    // The same instance is back in another row: nothing is read over the edits.
    const back = rowOf(seg);
    expect(service.isImportedBy(id, back)).toBe(true);
    const again = { ...segDisplaySet(), ...rowOf(seg), displaySetInstanceUID: id };
    await expect(service.createSegmentationForSEGDisplaySet(again, { owner: back })).resolves.toBe(
      id
    );
    service.releaseUnclaimedLabelmapImages(owned(again));
    expect(service.getSegmentation(id)).toBe(edited);

    service.beginSave(id).confirm({ SOPInstanceUID: 'stored' });
    expect(service.releaseImport(id, back)).toBe(true);
    expect(service.getSegmentation(id)).toBeUndefined();
  });

  it('releases an import at the end of a session, unsaved changes included', async () => {
    const owner = {};
    const id = await service.createSegmentationForSEGDisplaySet(segDisplaySet(), { owner });
    service.unlockSegmentation(id);
    paint(id);
    service.destroy();

    expect(service.hasUnsavedChanges()).toBe(false);
    expect(service.releaseImport(id, owner)).toBe(true);
    expect(service.getSegmentation(id)).toBeUndefined();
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
  it.each(['new', 'loaded', 'dynamic'])('can grow a %s mask past 255 segments', async kind => {
    let id: string;
    if (kind === 'loaded') {
      id = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
      service.unlockSegmentation(id);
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
    const { labelmapId, labelValue } = labelmap.segmentBindings[256];
    const [imageId] = labelmap.labelmaps[labelmapId].imageIds;
    const manager = cache.getImage(imageId).voxelManager;
    manager.setAtIndex(0, labelValue);
    expect(manager.getAtIndex(0)).toBe(labelValue);
    expect(manager.getScalarData()[0]).toBe(labelValue);
    if (kind === 'dynamic') {
      expect(manager.getWritableScalarData()).toBeUndefined();
    }
  });

  it('gives a loaded SEG one more layer when its 8-bit labels run out, also under a lock', async () => {
    const seg = segDisplaySet();
    const id = await service.createSegmentationForSEGDisplaySet(seg);
    service.unlockSegmentation(id);
    const before = voxelsOf(id);
    const labelmap = () => service.getSegmentation(id).representationData.Labelmap;
    for (let index = 4; index <= 255; index++) {
      service.addSegment(id, { active: false });
    }
    expect(Object.keys(labelmap().labelmaps)).toHaveLength(1);
    const [loadedLayer] = Object.keys(labelmap().labelmaps);

    // A lock on another segment does not stop it.
    service.setSegmentLocked(id, 2, true);
    expect(service.addSegment(id)).toBe(256);
    service.setSegmentLocked(id, 2, false);
    expect(service.addSegment(id)).toBe(257);

    const layers = labelmap().labelmaps;
    expect(Object.keys(layers)).toHaveLength(2);
    expect(labelmap().segmentBindings[255]).toEqual({ labelmapId: loadedLayer, labelValue: 255 });
    expect(labelmap().segmentBindings[257].labelmapId).toBe(
      labelmap().segmentBindings[256].labelmapId
    );
    expect(
      layers[loadedLayer].imageIds.map(imageId =>
        Array.from(cache.getImage(imageId).voxelManager.getScalarData())
      )
    ).toEqual(before);

    // The frames of the SEG go with it. Those of Cornerstone go when the cache needs their room.
    const added = layers[labelmap().segmentBindings[256].labelmapId].imageIds;
    added.forEach(frame => expect(cache.isImageEvictable(frame)).toBe(false));
    expect(service.remove(id)).toBe(true);
    layers[loadedLayer].imageIds.forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
    added.forEach(frame => expect(cache.isImageEvictable(frame)).toBe(true));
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
    frames.forEach(frame =>
      expect(cache.getImage(frame).voxelManager.getScalarData()).toBeInstanceOf(Uint8Array)
    );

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

describe('RTSTRUCT import', () => {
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
});

const importOf = {
  SEG: () => service.createSegmentationForSEGDisplaySet(segDisplaySet()),
  RTSTRUCT: () => service.createSegmentationForRTDisplaySet(rtDisplaySet()),
};

describe('loading an import for editing', () => {
  it('unlocks a SEG in place, with the same frames and segments', async () => {
    const id = await importOf.SEG();
    const stored = service.getSegmentation(id);
    const frames = segmentation.getLabelmapImageIds(id);

    expect(service.unlockSegmentation(id)).toBe(true);

    expect(service.getSegmentation(id)).toBe(stored);
    expect(service.getSegmentations()).toHaveLength(1);
    expect(segmentation.getLabelmapImageIds(id)).toEqual(frames);
    expect(segmentation.get(id).isReadOnly).toBe(false);
    expect(service.checkAccess('edit', { segmentationId: id })).toEqual({ allowed: true });
    expect(service.setSegmentLabel(id, 1, 'Left liver')).toBe(true);
    expect(service.getImport(id)).toMatchObject({ Modality: 'SEG', segmentationId: id });
  });

  it('unlocks the contours of an RTSTRUCT with it', async () => {
    const id = await importOf.RTSTRUCT();
    const uids = [...contourUIDs(id).values()].flatMap(set => [...set]);
    expect(uids).toHaveLength(3);
    uids.forEach(uid => expect(annotation.get(uid).isReadOnly).toBe(true));

    expect(service.unlockSegmentation(id)).toBe(true);

    expect([...contourUIDs(id).values()].flatMap(set => [...set])).toEqual(uids);
    uids.forEach(uid => {
      expect(annotation.get(uid).isReadOnly).toBe(false);
      expect(annotation.state.removeAnnotation(uid)).toBe(true);
    });
  });

  it('says whether it can be edited, not whether anything changed', async () => {
    const id = await importOf.SEG();
    service.unlockSegmentation(id);
    expect(service.unlockSegmentation(id)).toBe(true);
    expect(service.unlockSegmentation('missing')).toBe(false);

    const guarded = await importOf.SEG();
    setReadOnly({ collectionId: guarded }, true);
    expect(service.unlockSegmentation(guarded)).toBe(false);
  });

  it('shows the stored colors again, which a save writes, in every viewport', async () => {
    const id = await importOf.SEG();
    const viewports = { 'vp-1': fakeViewport('vp-1'), 'vp-2': fakeViewport('vp-2') };
    services.cornerstoneViewportService = {
      getCornerstoneViewport: (key: string) => viewports[key],
    };
    // The viewports are view-only here, so a color is for display.
    services.viewportGridService = {
      getState: () => ({ viewports: new Map(Object.keys(viewports).map(key => [key, {}])) }),
      getActiveViewportId: () => 'vp-1',
    };
    const colorIn = (key: string) => service.getSegmentColor(key, id, 1);
    expect(service.setSegmentColor('vp-2', id, 1, [1, 2, 3, 255])).toBe(true);
    expect(colorIn('vp-1')).toEqual([200, 0, 0, 255]);
    expect(colorIn('vp-2')).toEqual([1, 2, 3, 255]);

    service.unlockSegmentation(id);
    expect(colorIn('vp-2')).toEqual([200, 0, 0, 255]);

    // A display color from a time without edit access does not hide a new stored one.
    segmentation
      .get(id)
      .segment(1)
      .display.forViewport(viewports['vp-2'])
      .setStyle({
        color: [9, 9, 9, 255],
      });
    jest.spyOn(service, 'checkAccess').mockReturnValue({ allowed: true });
    expect(service.setSegmentColor('vp-1', id, 1, [7, 8, 9, 255])).toBe(true);
    expect(service.getSegmentation(id).segments[1].color).toEqual([7, 8, 9, 255]);
    expect(['vp-1', 'vp-2'].map(colorIn)).toEqual([
      [7, 8, 9, 255],
      [7, 8, 9, 255],
    ]);
  });
});

describe('removing a loaded import', () => {
  it.each(['SEG', 'RTSTRUCT'] as const)(
    'deletes an edited %s, which then loads from its file',
    async kind => {
      const source = kind === 'SEG' ? segDisplaySet() : rtDisplaySet();
      const load = () =>
        kind === 'SEG'
          ? service.createSegmentationForSEGDisplaySet(source)
          : service.createSegmentationForRTDisplaySet(source);
      const id = await load();
      const geometryIds: string[] =
        service.getSegmentation(id).representationData.Contour?.geometryIds ?? [];
      service.unlockSegmentation(id);
      service.setSegmentLabel(id, 1, 'Edited');
      const forgetCollection = jest.fn(() => expect(service.getSegmentation(id)).toBeDefined());
      services.viewportGridService = { forgetCollection };
      jest.spyOn(service, 'checkAccess').mockReturnValue({ allowed: true });

      expect(service.remove(id, 'vp-1')).toBe(true);

      // Told first, as for one that is only open.
      expect(forgetCollection.mock.calls).toEqual([[id]]);
      expect(service.getSegmentation(id)).toBeUndefined();
      expect(service.getImport(id)).toBeUndefined();
      expect(service.getSaveState(id)).toBeUndefined();
      expect(service.hasUnsavedChanges()).toBe(false);
      expect(collections.get(id)).toBeUndefined();
      geometryIds.forEach(geometryId => expect(cache.getGeometry(geometryId)).toBeUndefined());

      if (kind === 'SEG') {
        // The reader decodes the frames again.
        (source as ReturnType<typeof segDisplaySet>).labelMapImages = [labelGroup([[1], [2]])];
      }
      await expect(load()).resolves.toBe(id);
      expect(service.getSegmentation(id).segments[1].label).toBe(kind === 'SEG' ? 'Liver' : 'GTV');
      expect(segmentation.get(id).isReadOnly).toBe(true);
      expect(service.getSaveState(id)).toEqual({ dirty: false });
    }
  );

  it('refuses it for a locked segment, as for any segmentation', async () => {
    const id = await importOf.SEG();
    service.unlockSegmentation(id);
    service.setSegmentLocked(id, 1, true);
    // The viewport would allow it: the lock is what refuses.
    jest
      .spyOn(service, 'checkAccess')
      .mockImplementation((action, target) => display.check(action, target));
    const forgetCollection = jest.fn();
    services.viewportGridService = { forgetCollection };

    expect(service.remove(id, 'vp-1')).toBe(false);
    expect(service.getSegmentation(id)).toBeDefined();
    expect(forgetCollection).not.toHaveBeenCalled();

    service.setSegmentLocked(id, 1, false);
    expect(service.remove(id, 'vp-1')).toBe(true);
    expect(forgetCollection).toHaveBeenCalledTimes(1);
  });
});

describe('unsaved changes', () => {
  const create = {
    labelmap: () => service.createLabelmapForDisplaySet(ctDisplaySet as never),
    contour: () => service.createContourForDisplaySet(ctDisplaySet as never),
  };

  /** Adds a contour as the contour tools do. */
  function draw(segmentationId: string, segmentIndex = 1) {
    const [uid] = annotation.state.addAnnotations(
      [
        {
          annotationUID: nextId('contour'),
          metadata: {
            toolName: 'PlanarFreehandContourSegmentationTool',
            FrameOfReferenceUID: FRAME_OF_REFERENCE,
            referencedImageId: 'ref:1',
          },
          data: {
            contour: {
              closed: true,
              polyline: [
                [0, 0, 1],
                [2, 0, 1],
                [2, 2, 1],
              ],
            },
            segmentation: { segmentationId, segmentIndex },
            handles: {},
          },
        } as cstTypes.Annotation,
      ],
      { collectionId: service.getSegmentation(segmentationId).collectionId }
    );
    expect(uid).toBeDefined();
    return annotation.state.getAnnotation(uid);
  }

  it.each(['labelmap', 'contour'] as const)(
    'has nothing to lose in a new %s without a drawing, whatever its names',
    async kind => {
      const id = await create[kind]();
      service.setSegmentationLabel(id, 'Tumors');
      service.addSegment(id, { label: 'Second' });
      service.setSegmentLabel(id, 1, 'First');
      expect(service.removeSegment(id, 2)).toBe(true);

      expect(service.getSaveState(id)).toEqual({ dirty: false });
      expect(service.hasUnsavedChanges()).toBe(false);
    }
  );

  it.each(['labelmap', 'contour'] as const)('counts what is drawn in a new %s', async kind => {
    const changed = jest.fn();
    service.subscribe(service.EVENTS.SAVE_STATE_CHANGED, changed);
    const id = await create[kind]();

    if (kind === 'labelmap') {
      paint(id);
      paint(id);
    } else {
      draw(id);
    }

    expect(service.getSaveState(id)).toEqual({ dirty: true });
    expect(service.hasUnsavedChanges()).toBe(true);
    expect(changed.mock.calls).toEqual([[{ segmentationId: id, saveState: { dirty: true } }]]);

    expect(service.remove(id)).toBe(true);
    expect(service.getSaveState(id)).toBeUndefined();
    expect(service.hasUnsavedChanges()).toBe(false);
  });

  it('counts an edit that names no slices, such as a threshold, once a voxel holds it', async () => {
    const id = await create.labelmap();
    triggerSegmentationDataModified(id);
    expect(service.getSaveState(id).dirty).toBe(false);

    const [frame] = segmentation.getLabelmapImageIds(id);
    cache.getImage(frame).voxelManager.setAtIndex(0, 1);
    triggerSegmentationDataModified(id);
    expect(service.getSaveState(id).dirty).toBe(true);
  });

  it.each(['SEG', 'RTSTRUCT'] as const)(
    'has none in a %s that is opened, loaded, looked at and measured',
    async kind => {
      const id = await importOf[kind]();
      const look = () => {
        service.setActiveSegment(id, 2);
        service.setSegmentCachedStats(id, 1, { volume: 12 });
        service.setSegmentVisibility(undefined, id, 1, false);
        segmentation.get(id).display.setStyle({ fillAlpha: 0.1 });
      };
      look();
      service.setSegmentColor(undefined, id, 1, [1, 2, 3, 255]);
      expect(service.getSaveState(id)).toEqual({ dirty: false });

      service.unlockSegmentation(id);
      look();
      expect(service.setSegmentLocked(id, 1, true)).toBe(true);
      expect(service.setSegmentLocked(id, 1, false)).toBe(true);
      expect(service.getSaveState(id)).toEqual({ dirty: false });
      expect(service.hasUnsavedChanges()).toBe(false);
    }
  );

  it('has none in contours that arrive editable, until one changes', async () => {
    const id = await service.createSegmentationForRTDisplaySet(rtDisplaySet(), { readOnly: false });
    expect(service.getSaveState(id)).toEqual({ dirty: false });

    draw(id, 2);
    expect(service.getSaveState(id)).toEqual({ dirty: true });
  });

  it.each<[string, (id: string) => unknown]>([
    ['a voxel', id => paint(id)],
    ['the name', id => service.setSegmentationLabel(id, 'Renamed')],
    ['the name of a segment', id => service.setSegmentLabel(id, 1, 'Left liver')],
    ['the color of a segment', id => service.setSegmentColor(undefined, id, 1, [1, 1, 1, 255])],
    ['a new segment', id => service.addSegment(id)],
    ['a deleted segment', id => service.removeSegment(id, 3)],
  ])('counts %s of a loaded SEG', async (_, edit) => {
    const id = await importOf.SEG();
    service.unlockSegmentation(id);
    edit(id);
    expect(service.getSaveState(id)).toEqual({ dirty: true });
  });

  it('counts a changed or deleted contour of a loaded RTSTRUCT, not its new statistics', async () => {
    const id = await importOf.RTSTRUCT();
    service.unlockSegmentation(id);
    const [first, second] = [...contourUIDs(id).get(2)].map(annotation.state.getAnnotation);
    const { triggerAnnotationModified, removeAnnotation } = annotation.state;

    triggerAnnotationModified(first, undefined, csToolsEnums.ChangeTypes.StatsUpdated);
    expect(service.getSaveState(id).dirty).toBe(false);
    triggerAnnotationModified(first);
    expect(service.getSaveState(id).dirty).toBe(true);

    service.beginSave(id).confirm({ SOPInstanceUID: 'stored' });
    expect(removeAnnotation(second.annotationUID)).toBe(true);
    expect(service.getSaveState(id).dirty).toBe(true);
  });

  it('ignores data events of another representation, and of a view that changed', async () => {
    const contourId = await importOf.RTSTRUCT();
    const labelmapId = await importOf.SEG();
    service.unlockSegmentation(contourId);
    service.unlockSegmentation(labelmapId);

    // A labelmap derived from the contours, and a contour drawn from the labelmap.
    triggerSegmentationDataModified(contourId, [1], 1);
    triggerSegmentationDataModified(labelmapId, undefined, undefined, { voxelsUnchanged: true });
    const measurement = {
      annotationUID: nextId('bidirectional'),
      metadata: { toolName: 'SegmentBidirectional', segmentationId: labelmapId, segmentIndex: 1 },
      data: { segmentation: { segmentationId: labelmapId, segmentIndex: 1 } },
    } as unknown as cstTypes.Annotation;
    annotation.state.triggerAnnotationModified(measurement);

    expect(service.hasUnsavedChanges()).toBe(false);
  });

  it('tells the playback of a 4D labelmap from an edit of one of its groups', async () => {
    // Cornerstone's own listener: its event for a new group must stay apart from an edit.
    const { default: onDimensionGroupChanged } = jest.requireActual(
      '@cornerstonejs/tools/eventListeners/segmentation/dynamicVolumeDimensionGroupChangedListener'
    ) as { default: (evt: { detail: { volumeId: string } }) => void };
    const dynamic = {
      ...ctDisplaySet,
      imageIds: refs4D.flat(),
      isDynamicVolume: true,
      dynamicVolumeInfo: { isDynamicVolume: true, dimensionGroups: refs4D },
    } as AppTypes.DisplaySet;
    const id = await service.createLabelmapForDisplaySet(dynamic, { dimensionGroupScope: 'each' });
    // Cornerstone looks for a GPU when it makes the volume. jsdom has none.
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const labelmapVolume = service.getLabelmapVolume(id) as csTypes.IImageVolume & {
      dimensionGroupNumber: number;
    };
    let group = 1;
    const series = {
      get dimensionGroupNumber() {
        return group;
      },
      getCurrentDimensionGroupImageIds: () => refs4D[group - 1],
      getImageURIIndex: () => 0,
    };
    const getVolume = cache.getVolume.bind(cache);
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation(
        volumeId => (volumeId === 'series' ? series : getVolume(volumeId)) as never
      );
    const showGroup = (next: number) => {
      group = next;
      onDimensionGroupChanged({ detail: { volumeId: 'series' } });
      expect(labelmapVolume.dimensionGroupNumber).toBe(next);
    };
    const events = jest.fn();
    service.subscribe(service.EVENTS.SEGMENTATION_DATA_MODIFIED, events);

    showGroup(2);
    expect(events.mock.calls).toEqual([
      [{ segmentationId: id, dimensionGroupNumber: 2, dimensionGroupChanged: true }],
    ]);
    expect(service.getSaveState(id)).toEqual({ dirty: false });

    // An edit of the group that is not on display, without slices, of one segment or of several.
    for (const segmentIndex of [1, undefined]) {
      events.mockClear();
      triggerSegmentationDataModified(id, undefined, segmentIndex, { dimensionGroupNumber: 1 });
      expect(events.mock.calls).toEqual([
        [{ segmentationId: id, segmentIndex, dimensionGroupNumber: 1 }],
      ]);
      expect(service.getSaveState(id).dirty).toBe(true);
      service.beginSave(id).confirm({ SOPInstanceUID: 'stored' });
    }

    showGroup(1);
    expect(events).toHaveBeenLastCalledWith(
      expect.objectContaining({ dimensionGroupNumber: 1, dimensionGroupChanged: true })
    );
    expect(service.getSaveState(id).dirty).toBe(false);
  });
});

describe('saving', () => {
  it.each(['labelmap made here', 'loaded SEG'])(
    'saves a %s as the confirmed instance, which the next save follows',
    async kind => {
      const id =
        kind === 'loaded SEG'
          ? await importOf.SEG()
          : await service.createLabelmapForDisplaySet(ctDisplaySet as never);
      service.unlockSegmentation(id);
      paint(id);
      const imported = service.getImport(id);

      const { confirm } = service.beginSave(id);
      expect(service.getSaveState(id)).toEqual({ dirty: true });
      const stored = {
        SOPInstanceUID: 'saved-sop',
        SeriesInstanceUID: 'saved-series',
        StudyInstanceUID: 'study-1',
        dataSourceName: 'archive',
      };
      const dataset = { ...stored, PixelData: new Uint8Array(4), imageId: 'wadors:saved' };
      expect(confirm(dataset)).toBe(true);

      expect(service.getSaveState(id)).toEqual({
        dirty: false,
        saved: { ...stored, savedAt: expect.any(Number) },
      });
      expect(service.getSegmentation(id).predecessorImageId).toBe('wadors:saved');
      expect(service.hasUnsavedChanges()).toBe(false);
      // It is still the import of the row that loaded it.
      expect(service.getImport(id)).toBe(imported);

      service.setSegmentLabel(id, 1, 'After the save');
      expect(service.getSaveState(id)).toMatchObject({
        dirty: true,
        saved: { SOPInstanceUID: 'saved-sop' },
      });
    }
  );

  it('keeps an edit made during the store unsaved', async () => {
    const id = await importOf.SEG();
    service.unlockSegmentation(id);
    paint(id);
    const { confirm } = service.beginSave(id);
    paint(id, 2, 7);

    expect(confirm({ SOPInstanceUID: 'first', imageId: 'wadors:first' })).toBe(true);
    expect(service.getSaveState(id)).toMatchObject({
      dirty: true,
      saved: { SOPInstanceUID: 'first' },
    });
    expect(service.getSegmentation(id).predecessorImageId).toBe('wadors:first');
  });

  it('follows the save that started last, whichever is confirmed first', async () => {
    const id = await importOf.SEG();
    service.unlockSegmentation(id);
    paint(id);
    const first = service.beginSave(id);
    const second = service.beginSave(id);

    expect(second.confirm({ SOPInstanceUID: 'second', imageId: 'wadors:second' })).toBe(true);
    expect(first.confirm({ SOPInstanceUID: 'first', imageId: 'wadors:first' })).toBe(false);
    expect(service.getSaveState(id).saved.SOPInstanceUID).toBe('second');
    expect(service.getSegmentation(id).predecessorImageId).toBe('wadors:second');
  });

  it('ignores a receipt for a segmentation that was removed and loaded again', async () => {
    const seg = segDisplaySet();
    const id = await service.createSegmentationForSEGDisplaySet(seg);
    service.unlockSegmentation(id);
    paint(id);
    const { confirm } = service.beginSave(id);
    service.remove(id);
    expect(confirm({ SOPInstanceUID: 'late', imageId: 'wadors:late' })).toBe(false);

    seg.labelMapImages = [labelGroup([[1], [2]])];
    await service.createSegmentationForSEGDisplaySet(seg);
    expect(confirm({ SOPInstanceUID: 'late', imageId: 'wadors:late' })).toBe(false);
    expect(service.getSaveState(id)).toEqual({ dirty: false });
    expect(service.getSegmentation(id).predecessorImageId).toBe(seg.predecessorImageId);
    expect(() => service.beginSave('missing')).toThrow('Unknown segmentation');
  });

  it('counts a new name of an empty segmentation once it was stored', async () => {
    const id = await service.createLabelmapForDisplaySet(ctDisplaySet as never);
    service.setSegmentationLabel(id, 'Before');
    service.beginSave(id).confirm({ SOPInstanceUID: 'stored' });
    expect(service.getSaveState(id).dirty).toBe(false);

    service.setSegmentationLabel(id, 'After');
    expect(service.getSaveState(id).dirty).toBe(true);
  });

  it('finds a segmentation by the instances it was stored as, until it is removed', async () => {
    const instance = (SOPInstanceUID: string) => ({
      SOPInstanceUID,
      SeriesInstanceUID: 'series',
      StudyInstanceUID: 'study-1',
      dataSourceName: 'archive',
    });
    const opened = await importOf.SEG();
    const loaded = await importOf.SEG();
    const made = await service.createLabelmapForDisplaySet(ctDisplaySet as never);
    service.unlockSegmentation(loaded);
    service.beginSave(opened).confirm(instance('of-opened'));
    service.beginSave(loaded).confirm(instance('of-loaded'));
    service.beginSave(made).confirm(instance('of-made'));

    expect(service.findLoadedRevision(instance('of-loaded'))).toBe(loaded);
    paint(loaded);
    expect(service.findLoadedRevision(instance('of-loaded'))).toBe(loaded);
    // A read-only import is temporary. A local drawing needs no catalog entry.
    expect(service.findLoadedRevision(instance('of-opened'))).toBeUndefined();
    expect(service.findLoadedRevision(instance('of-made'))).toEqual({ segmentationId: made });
    service.remove(made);
    expect(service.findLoadedRevision(instance('of-made'))).toBeUndefined();
    expect(service.findLoadedRevision(instance('unknown'))).toBeUndefined();

    service.remove(loaded);
    expect(service.findLoadedRevision(instance('of-loaded'))).toBeUndefined();
  });

  it.each([
    ['SEG', 'RTSTRUCT'],
    ['RTSTRUCT', 'SEG'],
  ] as const)(
    'opens the stored %s as itself and a conversion to %s separately',
    async (native, converted) => {
      const id = await importOf[native]();
      service.unlockSegmentation(id);
      const original = { SOPInstanceUID: 'native', Modality: native };
      const exported = { SOPInstanceUID: 'converted', Modality: converted };
      service.beginSave(id).confirm(original);
      service.beginSave(id).confirm(exported);

      expect(service.findLoadedRevision(original)).toBe(id);
      expect(service.findLoadedRevision(exported)).toBeUndefined();
      expect(service.getSaveState(id)).toMatchObject({
        dirty: false,
        saved: { SOPInstanceUID: 'converted' },
      });
    }
  );

  it('leaves the predecessor of a read-only import alone when it is stored elsewhere', async () => {
    const seg = segDisplaySet();
    const id = await service.createSegmentationForSEGDisplaySet(seg);

    expect(
      service.beginSave(id).confirm({ SOPInstanceUID: 'export', imageId: 'wadors:export' })
    ).toBe(true);
    expect(service.getSegmentation(id).predecessorImageId).toBe(seg.predecessorImageId);
  });
});

describe('the segmentation that a viewport edits', () => {
  type Display = { activeSegmentationId?: string };
  let panes: Map<string, { display?: Display }>;
  let update: jest.Mock;

  beforeEach(() => {
    panes = new Map([
      ['vp-1', {}],
      ['vp-2', {}],
    ]);
    // As the grid does: it merges by key, and undefined clears a key.
    update = jest.fn((viewportId: string, { display }: { display: Display }) => {
      const next = { ...panes.get(viewportId).display, ...display };
      if (next.activeSegmentationId === undefined) {
        delete next.activeSegmentationId;
      }
      panes.set(viewportId, { display: next });
    });
    services.viewportGridService = { get: (id: string) => panes.get(id), update };
  });

  it('is kept in the grid for a viewport that is not mounted', async () => {
    const id = await service.createLabelmapForDisplaySet(ctDisplaySet as never);

    expect(service.setActiveSegmentation('vp-1', id)).toBe(true);

    expect(update.mock.calls).toEqual([['vp-1', { display: { activeSegmentationId: id } }]]);
    expect(panes.get('vp-2')).toEqual({});
    expect(service.setActiveSegmentation('unknown', id)).toBe(false);
    expect(service.setActiveSegmentation('vp-1', 'not-loaded')).toBe(false);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('is written to the grid and to the live viewport once, also when the grid answers with it', async () => {
    const id = await service.createLabelmapForDisplaySet(ctDisplaySet as never);
    const viewport = fakeViewport('vp-1');
    services.cornerstoneViewportService = {
      getCornerstoneViewport: (viewportId: string) =>
        viewportId === 'vp-1' ? viewport : undefined,
    };
    const chosen = () => context.forViewport(viewport).snapshot().activeSegmentationId;
    const write = update.getMockImplementation();
    update.mockImplementation((viewportId, patch) => {
      write(viewportId, patch);
      // A listener of the grid that selects what the grid says.
      service.setActiveSegmentation(viewportId, panes.get(viewportId).display.activeSegmentationId);
    });

    expect(service.setActiveSegmentation('vp-1', id)).toBe(true);
    expect(chosen()).toBe(id);
    expect(service.setActiveSegmentation('vp-1', id)).toBe(false);
    expect(update).toHaveBeenCalledTimes(1);

    expect(service.setActiveSegmentation('vp-1', undefined)).toBe(true);
    expect(chosen()).toBeUndefined();
    expect(panes.get('vp-1').display).toEqual({});
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('gives a viewport that mounted again the choice of the grid', async () => {
    const id = await service.createLabelmapForDisplaySet(ctDisplaySet as never);
    // With another one there, Cornerstone does not choose by itself.
    await service.createLabelmapForDisplaySet(ctDisplaySet as never);
    service.setActiveSegmentation('vp-1', id);
    const viewport = fakeViewport('vp-1');
    services.cornerstoneViewportService = { getCornerstoneViewport: () => viewport };

    expect(service.setActiveSegmentation('vp-1', id)).toBe(true);
    expect(context.forViewport(viewport).snapshot().activeSegmentationId).toBe(id);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('session cleanup', () => {
  it('releases segmentations and owned frames at the end of a session', async () => {
    const createdId = await service.createLabelmapForDisplaySet(ctDisplaySet as never);
    const importedId = await service.createSegmentationForSEGDisplaySet(segDisplaySet());
    service.unlockSegmentation(importedId);
    paint(createdId);
    paint(importedId);
    const frames = [createdId, importedId].flatMap(id => segmentation.getLabelmapImageIds(id));

    service.removeAllSegmentations();

    expect(service.getSegmentations()).toEqual([]);
    expect(service.hasUnsavedChanges()).toBe(false);
    frames.forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
  });

  it('stops listening on destroy, and starts clean in the next session', async () => {
    const id = await service.createLabelmapForDisplaySet(ctDisplaySet as never);
    const gone = await service.createLabelmapForDisplaySet(ctDisplaySet as never);
    const goneFrames = segmentation.getLabelmapImageIds(gone);
    paint(id);
    const { confirm } = service.beginSave(id);
    const removed = jest.fn();

    service.destroy();
    service.subscribe(service.EVENTS.SEGMENTATION_REMOVED, removed);

    expect(service.hasUnsavedChanges()).toBe(false);
    expect(confirm({ SOPInstanceUID: 'late' })).toBe(false);
    paint(id);
    expect(service.hasUnsavedChanges()).toBe(false);
    segmentation.removeSegmentation(gone);
    expect(removed).not.toHaveBeenCalled();

    service.onModeEnter();
    service.setSegmentationLabel(id, 'Renamed');
    expect(service.getSaveState(id)).toEqual({ dirty: true });
    // The frames of what went while nobody listened go with the session.
    service.destroy();
    goneFrames.forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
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
