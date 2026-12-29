/**
 * SEG export and import against the installed Cornerstone 6: the real
 * segmentation store, the real SEG adapter, and OHIF's SegmentationService.
 * Only the data source, the image loader of the stored SEG frames and the
 * metadata of three source images are stand-ins.
 */
import dcmjs from 'dcmjs';
import { cache, imageLoader, metaData, utilities as csUtilities } from '@cornerstonejs/core';
import {
  segmentation as cstSegmentation,
  annotation,
  collections,
  display as cstDisplay,
} from '@cornerstonejs/tools';
import { DisplaySetService } from '@ohif/core';

import { datasetToDicomPart10Buffer } from '../../default/src/utils/dicomWriter';
import SegmentationService from '../../cornerstone/src/services/SegmentationService/SegmentationService';
import commandsModule from './commandsModule';
import { extendSegDisplaySet } from './getSopClassHandlerModule';
import { LABELMAP_SEG_SOP_CLASS_UID, BITMAP_SEG_SOP_CLASS_UID } from './utils/segmentationConfig';

jest.mock('@ohif/extension-default', () => ({
  createReportDialogPrompt: jest.fn(),
  useUIStateStore: { getState: () => ({ uiState: {}, setUIState: () => undefined }) },
}));

const EXPLICIT_VR_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';
const FOR = '1.2.3.4.10';
const ROWS = 2;
const COLUMNS = 2;
const STUDY = '1.2.3.4.20';
const CT_SERIES = '1.2.3.4.30';
const sourceIds = [0, 1, 2].map(index => `ct:${index}`);
const sopOf = (index: number) => `1.2.3.4.30.${index + 1}`;

/** The SEG datasets the stand-in data source serves, by SOP instance UID. */
const storedSegs = new Map<string, Record<string, unknown>>();

/** What the viewer knows of a stored SEG, which the next revision names. */
function storedMetadata(type: string, dataset: Record<string, unknown> | undefined) {
  switch (dataset && type) {
    case 'instance':
      return dataset;
    case 'sopCommonModule':
      return { sopInstanceUID: dataset.SOPInstanceUID, sopClassUID: dataset.SOPClassUID };
    case 'generalStudyModule':
      return { studyInstanceUID: dataset.StudyInstanceUID };
    case 'generalImageModule':
      return { instanceNumber: dataset.InstanceNumber };
    case 'SeriesData':
      return {
        SeriesInstanceUID: dataset.SeriesInstanceUID,
        SeriesNumber: dataset.SeriesNumber,
        SeriesDescription: dataset.SeriesDescription,
      };
    default:
      return undefined;
  }
}

function sourceMetadata(type: string, imageId: string) {
  if (typeof imageId !== 'string') {
    return undefined;
  }
  if (imageId.startsWith('segtest:')) {
    return storedMetadata(type, storedSegs.get(imageId.split(':')[1].split('/')[0]));
  }
  if (!imageId.startsWith('ct:')) {
    return undefined;
  }
  const index = Number(imageId.split(':')[1]);
  const position = [0, 0, index * 2];
  const instance = {
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
    SOPInstanceUID: sopOf(index),
    SeriesInstanceUID: CT_SERIES,
    StudyInstanceUID: STUDY,
    FrameOfReferenceUID: FOR,
    Modality: 'CT',
    InstanceNumber: index + 1,
    Rows: ROWS,
    Columns: COLUMNS,
    ImagePositionPatient: position,
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    PixelSpacing: [1, 1],
    SliceThickness: 2,
    BitsAllocated: 16,
    BitsStored: 16,
    HighBit: 15,
    PixelRepresentation: 1,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    PatientName: 'Test^Patient',
    PatientID: 'P1',
    StudyDate: '20261221',
    SeriesNumber: 1,
  };
  switch (type) {
    case 'instance':
    case 'ImageData':
    case 'StudyData':
    case 'SeriesData':
      return instance;
    case 'imagePlaneModule':
      return {
        rows: ROWS,
        columns: COLUMNS,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: position,
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        sliceThickness: 2,
        frameOfReferenceUID: FOR,
      };
    case 'generalSeriesModule':
      return { modality: 'CT', seriesInstanceUID: CT_SERIES, studyInstanceUID: STUDY };
    case 'generalImageModule':
      return { sopInstanceUID: sopOf(index), instanceNumber: index + 1 };
    case 'imagePixelModule':
      return {
        rows: ROWS,
        columns: COLUMNS,
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 1,
        photometricInterpretation: 'MONOCHROME2',
      };
    default:
      return undefined;
  }
}

/** The stored frames of a SEG, decoded as the DICOM image loader gives them. */
function frameOf(dataset: Record<string, unknown>, frameNumber: number) {
  const raw = Array.isArray(dataset.PixelData) ? dataset.PixelData[0] : dataset.PixelData;
  const bytes =
    raw instanceof ArrayBuffer
      ? new Uint8Array(raw)
      : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  const buffer = bytes.slice().buffer;
  const length = ROWS * COLUMNS;
  if (Number(dataset.BitsAllocated) === 16) {
    return new Uint16Array(buffer.slice((frameNumber - 1) * length * 2, frameNumber * length * 2));
  }
  if (Number(dataset.BitsAllocated) === 8) {
    return new Uint8Array(buffer.slice((frameNumber - 1) * length, frameNumber * length));
  }
  // 1-bit BINARY frames are packed; unpack the frame.
  const bits = bytes;
  const frame = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const bit = (frameNumber - 1) * length + i;
    frame[i] = (bits[bit >> 3] >> (bit & 7)) & 1;
  }
  return frame;
}

const ctDisplaySet = {
  displaySetInstanceUID: 'ct-ds',
  SeriesInstanceUID: CT_SERIES,
  StudyInstanceUID: STUDY,
  FrameOfReferenceUID: FOR,
  SeriesNumber: 1,
  SeriesDescription: 'CT',
  Modality: 'CT',
  isReconstructable: true,
  imageIds: sourceIds,
  instances: sourceIds.map((_, index) => ({
    SOPInstanceUID: sopOf(index),
    SeriesInstanceUID: CT_SERIES,
  })),
};

let catalog: AppTypes.DisplaySet[];
let service: SegmentationService;
let servicesManager: AppTypes.ServicesManager;
let extensionManager: AppTypes.ExtensionManager;

beforeAll(() => {
  metaData.addProvider(sourceMetadata, 10000);
  imageLoader.registerImageLoader('segtest', imageId => {
    const [, rest] = imageId.split(':');
    const [sop, , frame] = rest.split('/');
    return {
      promise: Promise.resolve({
        imageId,
        getPixelData: () => frameOf(storedSegs.get(sop), Number(frame)),
      }),
    } as never;
  });
  sourceIds.forEach((imageId, index) =>
    imageLoader.createAndCacheLocalImage(imageId, {
      scalarData: new Int16Array(ROWS * COLUMNS).fill(index),
      dimensions: [COLUMNS, ROWS],
      spacing: [1, 1],
      origin: [0, 0, index * 2],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: FOR,
    })
  );
});

beforeEach(() => {
  catalog = [ctDisplaySet as unknown as AppTypes.DisplaySet];
  servicesManager = {
    services: {
      displaySetService: {
        getActiveDisplaySets: () => catalog,
        getDisplaySetByUID: (uid: string) =>
          catalog.find(displaySet => displaySet.displaySetInstanceUID === uid),
        getDisplaySetForSOPInstanceUID: (uid: string) =>
          catalog.find(displaySet => displaySet.SOPInstanceUID === uid),
        load: async (uid: string) => {
          const displaySet = catalog.find(candidate => candidate.displaySetInstanceUID === uid);
          await displaySet.load({});
          return displaySet;
        },
        resolveReferences: async (uid: string) =>
          catalog.find(displaySet => displaySet.displaySetInstanceUID === uid).resolveReferences(),
      },
      cornerstoneViewportService: { getCornerstoneViewport: () => undefined },
      customizationService: { getCustomization: () => undefined },
      uiNotificationService: { show: jest.fn() },
    },
  } as unknown as AppTypes.ServicesManager;
  service = new SegmentationService({ servicesManager });
  service.onModeEnter();
  servicesManager.services.segmentationService = service;
  const dataSource = {
    getConfig: () => ({ loadMultiframeAsPart10: false }),
    getImageIdsForInstance: ({ instance, frame }) =>
      `segtest:${instance.SOPInstanceUID}/frames/${frame ?? 1}`,
  };
  extensionManager = {
    getDataSources: () => [dataSource],
    getActiveDataSource: () => [dataSource],
    getActiveDataSourceDefinition: () => ({}),
    getDataSourceDefinition: () => ({}),
  } as unknown as AppTypes.ExtensionManager;
});

afterEach(() => {
  service.removeAllSegmentations();
  service.destroy();
  annotation.state.removeAllAnnotations();
  storedSegs.clear();
});

/** A segmentation over the source images, with the given voxel values per slice. */
async function paintedSegmentation(segments: Record<number, Array<[number, number]>>) {
  const segmentationId = await service.createLabelmapForDisplaySet(
    ctDisplaySet as unknown as AppTypes.DisplaySet,
    { label: 'Painted' }
  );
  for (const key of Object.keys(segments)) {
    const segmentIndex = Number(key);
    if (!service.getSegmentation(segmentationId).segments[segmentIndex]) {
      service.addSegment(segmentationId, { segmentIndex, label: `Segment ${segmentIndex}` });
    }
  }
  const stored = cstSegmentation.state.getSegmentation(segmentationId);
  for (const [key, voxels] of Object.entries(segments)) {
    const segmentIndex = Number(key);
    // Cornerstone binds a segment to a layer and a label value that the layer can hold.
    const labelValue = cstSegmentation.helpers.getLabelValueForSegment(stored, segmentIndex);
    const labelmap = stored.representationData.Labelmap;
    const binding = labelmap.segmentBindings[segmentIndex];
    const frames = labelmap.labelmaps[binding.labelmapId].imageIds;
    for (const [slice, voxel] of voxels) {
      const data = cache.getImage(frames[slice]).voxelManager.getWritableScalarData();
      data[voxel] = labelValue;
    }
  }
  return segmentationId;
}

function getActions(commandsManager: Record<string, unknown> = {}) {
  return commandsModule({
    servicesManager,
    extensionManager,
    commandsManager,
  } as never).actions;
}

const EXPLICIT = {
  sopClassUID: LABELMAP_SEG_SOP_CLASS_UID,
  transferSyntaxUID: EXPLICIT_VR_LITTLE_ENDIAN,
};

/** A stored SEG of one segment on the first and the last source image. */
async function storedSegDisplaySet() {
  const segmentationId = await paintedSegmentation({ 1: [[0, 0]], 2: [[2, 1]] });
  const { dataset } = await getActions().generateSegmentation({
    segmentationId,
    options: EXPLICIT,
  });
  service.remove(segmentationId);
  return storeSeg(dataset);
}

/** Stores a generated SEG with the stand-in data source and makes its display set. */
function storeSeg(dataset: Record<string, unknown>) {
  const SOPInstanceUID = dataset.SOPInstanceUID as string;
  storedSegs.set(SOPInstanceUID, dataset);
  const displaySet = {
    displaySetInstanceUID: `seg-ds-${SOPInstanceUID}`,
    instance: dataset,
    instances: [dataset],
    handler: 'segmentation',
  } as unknown as AppTypes.DisplaySet;
  extendSegDisplaySet(displaySet, { servicesManager, extensionManager });
  catalog.push(displaySet);
  return displaySet;
}

describe('SEG roundtrip', () => {
  it('stores each segment on its exact source image, and loads it back read-only', async () => {
    const segmentationId = await paintedSegmentation({
      1: [
        [0, 0],
        [0, 1],
      ],
      7: [[2, 3]],
    });

    const { dataset } = await getActions().generateSegmentation({
      segmentationId,
      options: {
        sopClassUID: LABELMAP_SEG_SOP_CLASS_UID,
        transferSyntaxUID: EXPLICIT_VR_LITTLE_ENDIAN,
      },
    });

    const frameSources = (dataset.PerFrameFunctionalGroupsSequence as Record<string, never>[]).map(
      frame => {
        const derivation = [frame.DerivationImageSequence].flat()[0] as Record<string, never>;
        return ([derivation.SourceImageSequence].flat()[0] as Record<string, string>)
          .ReferencedSOPInstanceUID;
      }
    );
    expect(frameSources).toEqual([sopOf(0), sopOf(2)]);

    const segDisplaySet = storeSeg(dataset);
    expect(segDisplaySet.referencedDisplaySetInstanceUID).toBe('ct-ds');
    expect(segDisplaySet.isLoaded).toBe(false);

    const progress = [];
    await segDisplaySet.load({ onProgress: report => progress.push(report.fraction) });

    const id = segDisplaySet.displaySetInstanceUID;
    const loaded = cstSegmentation.state.getSegmentation(id);
    expect(loaded.collectionId).toBe(id);
    expect(cstSegmentation.get(id).isReadOnly).toBe(true);
    expect(Object.keys(loaded.segments).map(Number)).toEqual([1, 7]);
    expect(segDisplaySet.isLoaded).toBe(true);
    expect(progress[progress.length - 1]).toBe(1);

    const frames =
      loaded.representationData.Labelmap.imageIds ??
      Object.values(loaded.representationData.Labelmap.labelmaps)[0].imageIds;
    const voxels = frames.map(imageId => Array.from(cache.getImage(imageId).getPixelData()));
    expect(voxels).toEqual([
      [1, 1, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 7],
    ]);

    // A second load keeps the loaded SEG.
    const stored = service.getSegmentation(id);
    await segDisplaySet.load({});
    expect(service.getSegmentation(id)).toBe(stored);
  });

  it('writes a segment above 255 as 16 bits, loads it under its own number, and writes it back as it was', async () => {
    const segmentationId = await paintedSegmentation({ 1: [[0, 0]], 300: [[1, 2]] });

    const { dataset } = await getActions().generateSegmentation({
      segmentationId,
      options: {
        sopClassUID: LABELMAP_SEG_SOP_CLASS_UID,
        transferSyntaxUID: EXPLICIT_VR_LITTLE_ENDIAN,
      },
    });

    expect(Number(dataset.BitsAllocated)).toBe(16);
    expect(Array.from(frameOf(dataset, 2))).toEqual([0, 0, 300, 0]);

    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});
    const id = segDisplaySet.displaySetInstanceUID;
    const loaded = cstSegmentation.state.getSegmentation(id);
    expect(Object.keys(loaded.segments).map(Number)).toEqual([1, 300]);
    // An 8-bit frame holds segment 300 under a label it can hold.
    expect(loaded.representationData.Labelmap.segmentBindings[300].labelValue).toBe(2);
    expect(voxelsOf(id, 300)).toEqual([
      [0, 0, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 0],
    ]);

    const { dataset: again } = await getActions().generateSegmentation({
      segmentationId: id,
      options: EXPLICIT,
    });
    expect(numbersOf(again)).toEqual([1, 300, 0]);
    expect(Number(again.BitsAllocated)).toBe(16);
    expect(framesOf(again)).toEqual(framesOf(dataset));
  });

  it('writes overlapping layers as a BINARY SEG, and loads every segment back', async () => {
    const segmentationId = await paintedSegmentation({ 1: [[0, 0]] });
    // A second layer that holds segment 2 on the same voxel.
    service.addSegment(segmentationId, { segmentIndex: 2, label: 'Overlap' });
    cstSegmentation.helpers.moveSegmentToPrivateLabelmap(segmentationId, 2);
    const moved = cstSegmentation.state.getSegmentation(segmentationId).representationData.Labelmap;
    const binding = moved.segmentBindings[2];
    const frame = moved.labelmaps[binding.labelmapId].imageIds[0];
    cache.getImage(frame).voxelManager.getWritableScalarData()[0] = binding.labelValue;

    const { dataset } = await getActions().generateSegmentation({
      segmentationId,
      options: {
        sopClassUID: LABELMAP_SEG_SOP_CLASS_UID,
        transferSyntaxUID: EXPLICIT_VR_LITTLE_ENDIAN,
      },
    });

    expect(dataset.SOPClassUID).toBe(BITMAP_SEG_SOP_CLASS_UID);
    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});
    const loaded = cstSegmentation.state.getSegmentation(segDisplaySet.displaySetInstanceUID);
    expect(Object.values(loaded.segments).map(segment => segment.label)).toEqual([
      'Segment 1',
      'Overlap',
    ]);
    expect(Object.keys(loaded.representationData.Labelmap.labelmaps)).toHaveLength(2);
  });

  it('gives a BINARY SEG the slice thickness of its source images, for one slice or for slices apart', async () => {
    const painted: Record<number, Array<[number, number]>>[] = [
      { 1: [[1, 0]] },
      { 1: [[0, 0]], 2: [[2, 1]] },
    ];
    for (const segments of painted) {
      const segmentationId = await paintedSegmentation(segments);
      for (const sopClassUID of [BITMAP_SEG_SOP_CLASS_UID, LABELMAP_SEG_SOP_CLASS_UID]) {
        const { stored } = await storedAs(segmentationId, sopClassUID);
        const [shared] = itemsOf(stored.SharedFunctionalGroupsSequence);
        expect(Number(itemsOf(shared.PixelMeasuresSequence)[0].SliceThickness)).toBe(2);
      }
      service.remove(segmentationId);
    }
  });

  it('writes a segment whose label was cleared under a label of its number, in both classes', async () => {
    const segmentationId = await paintedSegmentation({ 1: [[0, 0]], 2: [[2, 1]] });
    service.setSegmentLabel(segmentationId, 2, '');

    for (const sopClassUID of [BITMAP_SEG_SOP_CLASS_UID, LABELMAP_SEG_SOP_CLASS_UID]) {
      const { stored } = await storedAs(segmentationId, sopClassUID);
      expect(itemsOf(stored.SegmentSequence).map(segment => segment.SegmentLabel)).toEqual([
        'Segment 1',
        'Segment 2',
        ...(sopClassUID === LABELMAP_SEG_SOP_CLASS_UID ? ['Background'] : []),
      ]);
    }
  });
});

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);
const itemsOf = (sequence: unknown) => [sequence].flat() as Record<string, unknown>[];
const numbersOf = (dataset: Record<string, unknown>) =>
  itemsOf(dataset.SegmentSequence).map(segment => Number(segment.SegmentNumber));
const framesOf = (dataset: Record<string, unknown>) =>
  range(1, Number(dataset.NumberOfFrames)).map(frame => Array.from(frameOf(dataset, frame)));

/** Where a segment of a loaded segmentation is, slice by slice: 1 at its voxels. */
function voxelsOf(segmentationId: string, segmentIndex: number) {
  const { labelmaps, segmentBindings } =
    cstSegmentation.state.getSegmentation(segmentationId).representationData.Labelmap;
  const { labelmapId, labelValue } = segmentBindings[segmentIndex];
  return labelmaps[labelmapId].imageIds.map(imageId =>
    Array.from(cache.getImage(imageId).getPixelData(), value => (value === labelValue ? 1 : 0))
  );
}

/** The voxel values of every layer of a loaded segmentation. */
function layerValuesOf(segmentationId: string) {
  const { labelmaps } =
    cstSegmentation.state.getSegmentation(segmentationId).representationData.Labelmap;
  return Object.values(labelmaps).map(layer =>
    layer.imageIds.map(imageId => Array.from(cache.getImage(imageId).getPixelData()))
  );
}

/** A stored LABELMAP SEG of the given segments, painted, then removed from the viewer. */
async function labelmapSeg(segments: Record<number, Array<[number, number]>>) {
  const segmentationId = await paintedSegmentation(segments);
  const { dataset } = await getActions().generateSegmentation({
    segmentationId,
    options: EXPLICIT,
  });
  service.remove(segmentationId);
  return dataset as Record<string, unknown>;
}

/** A stored BINARY SEG of segments 1 and 2 on the same voxel. */
async function overlappingBinarySeg() {
  const segmentationId = await paintedSegmentation({ 1: [[0, 0]] });
  service.addSegment(segmentationId, { segmentIndex: 2, label: 'Overlap' });
  cstSegmentation.helpers.moveSegmentToPrivateLabelmap(segmentationId, 2);
  const moved = cstSegmentation.state.getSegmentation(segmentationId).representationData.Labelmap;
  const binding = moved.segmentBindings[2];
  const frame = moved.labelmaps[binding.labelmapId].imageIds[0];
  cache.getImage(frame).voxelManager.getWritableScalarData()[0] = binding.labelValue;
  const { dataset } = await getActions().generateSegmentation({
    segmentationId,
    options: EXPLICIT,
  });
  service.remove(segmentationId);
  return dataset as Record<string, unknown>;
}

/** Declares the segments 1 to `count` in a stored SEG, copies of its first one. */
function declareSegments(dataset: Record<string, unknown>, count: number) {
  const [first] = itemsOf(dataset.SegmentSequence);
  dataset.SegmentSequence = range(1, count).map(SegmentNumber => ({
    ...first,
    SegmentNumber,
    SegmentLabel: `Segment ${SegmentNumber}`,
  }));
}

/** Writes a SEG as OHIF stores it, and reads the Part 10 bytes back. */
function throughPart10(dataset: Record<string, unknown>) {
  const { dict } = dcmjs.data.DicomMessage.readFile(datasetToDicomPart10Buffer(dataset));
  return dcmjs.data.DicomMetaDictionary.naturalizeDataset(dict) as Record<string, unknown>;
}

const LIVER = {
  SegmentLabel: 'Liver',
  SegmentDescription: 'Whole liver',
  SegmentAlgorithmType: 'AUTOMATIC',
  SegmentAlgorithmName: 'TotalSegmentator',
  SegmentedPropertyCategoryCodeSequence: [
    { CodeValue: '123037004', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Anatomical Structure' },
  ],
  SegmentedPropertyTypeCodeSequence: [
    { CodeValue: '10200004', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Liver' },
  ],
  AnatomicRegionSequence: [
    { CodeValue: '818981001', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Abdomen' },
  ],
  TrackingID: 'liver-1',
  TrackingUID: '1.2.826.0.1.3680043.8.498.1',
};

const SPLEEN = {
  ...LIVER,
  SegmentLabel: 'Spleen',
  SegmentDescription: 'Whole spleen',
  SegmentedPropertyTypeCodeSequence: [
    { CodeValue: '78961009', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Spleen' },
  ],
  TrackingID: 'spleen-1',
  TrackingUID: '1.2.826.0.1.3680043.8.498.2',
};

/** The coded attributes of a written SegmentSequence item, as plain values. */
const codesOf = (segment: Record<string, unknown>) => ({
  category: itemsOf(segment.SegmentedPropertyCategoryCodeSequence)[0]?.CodeValue,
  type: itemsOf(segment.SegmentedPropertyTypeCodeSequence)[0]?.CodeValue,
  region: itemsOf(segment.AnatomicRegionSequence)[0]?.CodeValue,
  algorithm: [segment.SegmentAlgorithmType, segment.SegmentAlgorithmName],
  tracking: [segment.TrackingID, segment.TrackingUID],
  description: segment.SegmentDescription,
});

/** Paints (or with `value` 0, erases) voxels of a segment where Cornerstone keeps it. */
function setVoxels(
  segmentationId: string,
  segmentIndex: number,
  voxels: Array<[number, number]>,
  value?: 0
) {
  const stored = cstSegmentation.state.getSegmentation(segmentationId);
  const labelValue = cstSegmentation.helpers.getLabelValueForSegment(stored, segmentIndex);
  const { labelmaps, segmentBindings } = stored.representationData.Labelmap;
  const frames = labelmaps[segmentBindings[segmentIndex].labelmapId].imageIds;
  for (const [slice, voxel] of voxels) {
    cache.getImage(frames[slice]).voxelManager.getWritableScalarData()[voxel] = value ?? labelValue;
  }
}

/** Writes a segmentation as a SEG of the given class, through Part 10. */
async function storedAs(segmentationId: string, sopClassUID: string) {
  const { dataset } = await getActions().generateSegmentation({
    segmentationId,
    options: { sopClassUID, transferSyntaxUID: EXPLICIT_VR_LITTLE_ENDIAN },
  });
  return { dataset: dataset as Record<string, unknown>, stored: throughPart10(dataset) };
}

/** The written segments by label: their codes, algorithm and tracking included. */
const segmentsByLabel = (stored: Record<string, unknown>) =>
  Object.fromEntries(
    itemsOf(stored.SegmentSequence)
      .filter(segment => Number(segment.SegmentNumber) !== Number(stored.PixelPaddingValue))
      .map(segment => [String(segment.SegmentLabel), codesOf(segment)] as const)
  );

/** The segment of each frame of a BINARY SEG: its reference and its dimension index. */
const frameSegmentsOf = (stored: Record<string, unknown>) =>
  itemsOf(stored.PerFrameFunctionalGroupsSequence).map(frame => [
    Number(itemsOf(frame.SegmentIdentificationSequence)[0].ReferencedSegmentNumber),
    Number([itemsOf(frame.FrameContentSequence)[0].DimensionIndexValues].flat()[0]),
  ]);

describe('SEG segment numbers and attributes', () => {
  it('loads every segment of an overlapping BINARY SEG whose numbers are sparse', async () => {
    const dataset = await overlappingBinarySeg();
    // Number segment 2 as 5, its frames included: the 6.0 adapter alone reads
    // overlapping segments as 1 and 2, and would drop segment 5.
    itemsOf(dataset.SegmentSequence).forEach(segment => {
      if (Number(segment.SegmentNumber) === 2) {
        segment.SegmentNumber = 5;
      }
    });
    itemsOf(dataset.PerFrameFunctionalGroupsSequence).forEach(frame => {
      const [identification] = itemsOf(frame.SegmentIdentificationSequence);
      if (Number([identification.ReferencedSegmentNumber].flat()[0]) === 2) {
        identification.ReferencedSegmentNumber = 5;
      }
    });

    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});

    const id = segDisplaySet.displaySetInstanceUID;
    const loaded = cstSegmentation.state.getSegmentation(id);
    expect(Object.keys(loaded.segments).map(Number)).toEqual([1, 5]);
    expect(loaded.segments[5].label).toBe('Overlap');
    const atFirstVoxel = [
      [1, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    expect(voxelsOf(id, 1)).toEqual(atFirstVoxel);
    expect(voxelsOf(id, 5)).toEqual(atFirstVoxel);
  });

  it('uses visible native colors at palette boundaries when no color was stored', async () => {
    const dataset = await labelmapSeg({ 255: [[0, 0]], 510: [[1, 2]] });
    for (const segment of itemsOf(dataset.SegmentSequence)) {
      delete segment.RecommendedDisplayCIELabValue;
    }
    const record = storeSeg(dataset);
    await record.load({});
    for (const index of [255, 510]) {
      const color = service.getSegmentColor(undefined, record.displaySetInstanceUID, index);
      expect(color).toEqual(cstDisplay.defaultSegmentColor(index));
      expect(color[3]).toBe(255);
    }
  });

  it('loads more than 255 segments into layers of 255 labels, and writes them back as they were', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 300: [[1, 2]] });
    declareSegments(dataset, 310);

    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});

    const id = segDisplaySet.displaySetInstanceUID;
    const loaded = cstSegmentation.state.getSegmentation(id);
    expect(Object.keys(loaded.segments).map(Number)).toEqual(range(1, 310));
    const { labelmaps, segmentBindings } = loaded.representationData.Labelmap;
    const [first, second] = Object.keys(labelmaps);
    expect(Object.keys(labelmaps)).toHaveLength(2);
    // The second read holds the numbers 256 to 310 under the labels 1 to 55.
    expect(segmentBindings[255]).toEqual({ labelmapId: first, labelValue: 255 });
    expect(segmentBindings[300]).toEqual({ labelmapId: second, labelValue: 45 });
    expect(voxelsOf(id, 300)).toEqual([
      [0, 0, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 0],
    ]);

    const { dataset: again } = await getActions().generateSegmentation({
      segmentationId: id,
      options: EXPLICIT,
    });
    expect(numbersOf(again)).toEqual([...range(1, 310), 0]);
    expect(framesOf(again)).toEqual(framesOf(dataset));

    // Every 8-bit label of the first layer is taken, and a new segment is drawn.
    service.unlockSegmentation(id);
    const drawnBefore = voxelsOf(id, 300);
    expect(service.addSegment(id, { segmentIndex: 311, label: 'New' })).toBe(311);
    setVoxels(id, 311, [[0, 3]]);
    expect(voxelsOf(id, 300)).toEqual(drawnBefore);
    const { dataset: grown } = await getActions().generateSegmentation({
      segmentationId: id,
      options: EXPLICIT,
    });
    expect(numbersOf(grown)).toEqual([...range(1, 311), 0]);
    expect(framesOf(grown)).toEqual([
      [1, 0, 0, 311],
      [0, 0, 300, 0],
    ]);
  });

  it('stores a loaded segment above 255 in RLE, the default syntax, as the image loader decodes it', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 300: [[1, 2]] });
    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});

    const { dataset: rle } = await getActions().generateSegmentation({
      segmentationId: segDisplaySet.displaySetInstanceUID,
      options: { sopClassUID: LABELMAP_SEG_SOP_CLASS_UID },
    });
    const stored = throughPart10(rle);

    // The image loader's own RLE decoder, which the viewer decodes the stored
    // SEG with. Imported alone: the loader's index loads every codec.
    const { default: decodeRLE } = jest.requireActual(
      '@cornerstonejs/dicom-image-loader/shared/decoders/decodeRLE'
    ) as {
      default: (frame: object, data: Uint8Array) => Promise<{ pixelData: ArrayLike<number> }>;
    };
    const frames = await Promise.all(
      [stored.PixelData].flat().map(async fragment => {
        const frame = { rows: ROWS, columns: COLUMNS, bitsAllocated: 16, samplesPerPixel: 1 };
        const decoded = await decodeRLE(
          { ...frame, pixelRepresentation: 0 },
          new Uint8Array(fragment as ArrayBuffer)
        );
        return Array.from(decoded.pixelData);
      })
    );
    expect(Number(stored.BitsAllocated)).toBe(16);
    expect(frames).toEqual(framesOf(dataset));
  });

  it('keeps the coded attributes of each segment through an edit and a store', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 2: [[2, 1]] });
    Object.assign(itemsOf(dataset.SegmentSequence)[0], LIVER);

    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});
    const segmentationId = segDisplaySet.displaySetInstanceUID;
    service.unlockSegmentation(segmentationId);
    service.setSegmentLabel(segmentationId, 1, 'Edited liver');

    const { dataset: stored } = await getActions().generateSegmentation({
      segmentationId,
      options: EXPLICIT,
    });
    const [liver, other] = itemsOf(throughPart10(stored).SegmentSequence);
    expect(liver.SegmentLabel).toBe('Edited liver');
    expect(codesOf(liver)).toEqual({
      category: '123037004',
      type: '10200004',
      region: '818981001',
      algorithm: ['AUTOMATIC', 'TotalSegmentator'],
      tracking: ['liver-1', '1.2.826.0.1.3680043.8.498.1'],
      description: 'Whole liver',
    });
    // A segment without coded attributes of its own keeps the made ones.
    expect(codesOf(other).type).toBe('T-D0050');

    // Binary frame references must retain tracking IDs, anatomy and coded values too.
    const { dataset: binary } = await getActions().generateSegmentation({
      segmentationId,
      options: {
        sopClassUID: BITMAP_SEG_SOP_CLASS_UID,
        transferSyntaxUID: EXPLICIT_VR_LITTLE_ENDIAN,
      },
    });
    const [binaryLiver] = itemsOf(throughPart10(binary).SegmentSequence);
    expect(codesOf(binaryLiver)).toEqual(codesOf(liver));
  });

  it('numbers BINARY segments from 1 in the order of their sparse numbers, an empty one in its place', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 300: [[1, 2]] });
    const [first, last] = itemsOf(dataset.SegmentSequence).filter(
      item => Number(item.SegmentNumber) > 0
    );
    Object.assign(last, LIVER);
    dataset.SegmentSequence = [first, { ...first, SegmentNumber: 17, SegmentLabel: 'Empty' }, last];
    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});
    const loaded = segDisplaySet.displaySetInstanceUID;

    const { dataset: binary, stored } = await storedAs(loaded, BITMAP_SEG_SOP_CLASS_UID);

    // BINARY segment numbers run 1, 2, 3 (PS3.3 C.8.20.2.4): 1, 17 and 300 keep their order.
    const encoded = itemsOf(stored.SegmentSequence);
    expect(encoded.map(row => [Number(row.SegmentNumber), row.SegmentLabel])).toEqual([
      [1, 'Segment 1'],
      [2, 'Empty'],
      [3, 'Liver'],
    ]);
    expect(codesOf(encoded[2])).toEqual(codesOf(last));
    // Each frame names the new number of its segment, as a reference and as a dimension index.
    expect(frameSegmentsOf(stored)).toEqual([
      [1, 1],
      [3, 3],
    ]);
    const saved = storeSeg(binary);
    await saved.load({});
    expect(voxelsOf(saved.displaySetInstanceUID, 1)).toEqual(voxelsOf(loaded, 1));
    expect(voxelsOf(saved.displaySetInstanceUID, 3)).toEqual(voxelsOf(loaded, 300));
    expect(
      voxelsOf(saved.displaySetInstanceUID, 2)
        .flat()
        .every(v => v === 0)
    ).toBe(true);
  });

  it('keeps the number and the place of every segment of a BINARY re-save when an empty one sits between others', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 3: [[2, 1]] });
    const [first, third] = itemsOf(dataset.SegmentSequence).filter(
      item => Number(item.SegmentNumber) > 0
    );
    dataset.SegmentSequence = [first, { ...first, SegmentNumber: 2, SegmentLabel: 'Empty' }, third];
    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});
    const loaded = segDisplaySet.displaySetInstanceUID;

    const { dataset: binary, stored } = await storedAs(loaded, BITMAP_SEG_SOP_CLASS_UID);

    const rows = [
      [1, 'Segment 1'],
      [2, 'Empty'],
      [3, 'Segment 3'],
    ];
    expect(
      itemsOf(stored.SegmentSequence).map(row => [Number(row.SegmentNumber), row.SegmentLabel])
    ).toEqual(rows);
    expect(frameSegmentsOf(stored)).toEqual([
      [1, 1],
      [3, 3],
    ]);
    const saved = storeSeg(binary);
    await saved.load({});
    const savedId = saved.displaySetInstanceUID;
    expect(
      Object.values(cstSegmentation.state.getSegmentation(savedId).segments).map(segment => [
        segment.segmentIndex,
        segment.label,
      ])
    ).toEqual(rows);
    [1, 2, 3].forEach(segmentIndex =>
      expect(voxelsOf(savedId, segmentIndex)).toEqual(voxelsOf(loaded, segmentIndex))
    );
  });

  it('writes a loaded AUTOMATIC segment as SEMIAUTOMATIC once its voxels changed, and every other segment as it was', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 2: [[2, 1]], 3: [[1, 3]] });
    const [liver, spleen] = itemsOf(dataset.SegmentSequence).filter(
      item => Number(item.SegmentNumber) > 0
    );
    Object.assign(liver, LIVER);
    Object.assign(spleen, SPLEEN);
    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});
    const id = segDisplaySet.displaySetInstanceUID;
    const made = codesOf({
      SegmentedPropertyCategoryCodeSequence: { CodeValue: 'T-D0050' },
      SegmentedPropertyTypeCodeSequence: { CodeValue: 'T-D0050' },
      SegmentAlgorithmType: 'MANUAL',
    });
    const classes = [LABELMAP_SEG_SOP_CLASS_UID, BITMAP_SEG_SOP_CLASS_UID];

    service.unlockSegmentation(id);
    for (const sopClassUID of classes) {
      // Loading it for editing changes nothing by itself.
      expect(segmentsByLabel((await storedAs(id, sopClassUID)).stored)).toEqual({
        Liver: codesOf(LIVER),
        Spleen: codesOf(SPLEEN),
        'Segment 3': made,
      });
    }
    const binary = storeSeg((await storedAs(id, BITMAP_SEG_SOP_CLASS_UID)).dataset);

    // The liver gets a voxel; a spleen voxel is erased and painted back.
    setVoxels(id, 1, [[1, 0]]);
    setVoxels(id, 2, [[2, 1]], 0);
    setVoxels(id, 2, [[2, 1]]);
    // The manual segment grows, and a new segment is drawn.
    setVoxels(id, 3, [[0, 3]]);
    service.addSegment(id, { segmentIndex: 4, label: 'Drawn' });
    setVoxels(id, 4, [[0, 2]]);

    for (const sopClassUID of classes) {
      expect(segmentsByLabel((await storedAs(id, sopClassUID)).stored)).toEqual({
        Liver: { ...codesOf(LIVER), algorithm: ['SEMIAUTOMATIC', 'TotalSegmentator'] },
        Spleen: codesOf(SPLEEN),
        'Segment 3': made,
        Drawn: made,
      });
    }

    // A BINARY SEG loads with the same knowledge of its segments.
    await binary.load({});
    const binaryId = binary.displaySetInstanceUID;
    service.unlockSegmentation(binaryId);
    setVoxels(binaryId, 2, [[0, 1]]);
    expect(
      segmentsByLabel((await storedAs(binaryId, LABELMAP_SEG_SOP_CLASS_UID)).stored)
    ).toMatchObject({
      Liver: { algorithm: ['AUTOMATIC', 'TotalSegmentator'] },
      Spleen: { algorithm: ['SEMIAUTOMATIC', 'TotalSegmentator'] },
    });
  });

  it('tells an edited AUTOMATIC segment from untouched ones when the segments overlap in layers', async () => {
    const dataset = await overlappingBinarySeg();
    itemsOf(dataset.SegmentSequence).forEach(segment =>
      Object.assign(segment, { SegmentAlgorithmType: 'AUTOMATIC', SegmentAlgorithmName: 'Model' })
    );
    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});
    const id = segDisplaySet.displaySetInstanceUID;
    service.unlockSegmentation(id);
    const algorithms = async () =>
      Object.fromEntries(
        Object.entries(segmentsByLabel((await storedAs(id, BITMAP_SEG_SOP_CLASS_UID)).stored)).map(
          ([label, codes]) => [label, codes.algorithm]
        )
      );

    expect(await algorithms()).toEqual({
      'Segment 1': ['AUTOMATIC', 'Model'],
      Overlap: ['AUTOMATIC', 'Model'],
    });
    setVoxels(id, 2, [[1, 3]]);
    expect(await algorithms()).toEqual({
      'Segment 1': ['AUTOMATIC', 'Model'],
      Overlap: ['SEMIAUTOMATIC', 'Model'],
    });
  });

  it('gives a segment drawn in place of a deleted loaded one none of the loaded attributes', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 2: [[2, 1]] });
    Object.assign(
      itemsOf(dataset.SegmentSequence).filter(item => Number(item.SegmentNumber) > 0)[1],
      SPLEEN
    );
    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});
    const id = segDisplaySet.displaySetInstanceUID;
    service.unlockSegmentation(id);

    service.removeSegment(id, 2);
    service.addSegment(id, { segmentIndex: 2, label: 'Redrawn' });
    // The voxel of the deleted spleen.
    setVoxels(id, 2, [[2, 1]]);

    for (const sopClassUID of [LABELMAP_SEG_SOP_CLASS_UID, BITMAP_SEG_SOP_CLASS_UID]) {
      const { Redrawn } = segmentsByLabel((await storedAs(id, sopClassUID)).stored);
      expect(Redrawn).toEqual({
        category: 'T-D0050',
        type: 'T-D0050',
        algorithm: ['MANUAL', undefined],
        tracking: [undefined, undefined],
      });
    }
  });

  it('does not load the voxels of a segment that the SEG does not declare, nor wrap them', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 300: [[1, 2]] });
    dataset.SegmentSequence = itemsOf(dataset.SegmentSequence).filter(
      segment => Number(segment.SegmentNumber) === 1
    );
    const { uiNotificationService } = servicesManager.services;

    const segDisplaySet = storeSeg(dataset);
    await segDisplaySet.load({});

    const id = segDisplaySet.displaySetInstanceUID;
    expect(Object.keys(cstSegmentation.state.getSegmentation(id).segments)).toEqual(['1']);
    expect(layerValuesOf(id)).toEqual([
      [
        [1, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ],
    ]);
    expect(uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('no segment declares (300)') })
    );
  });

  it('releases the frames of every read when the loaded SEG is removed', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 300: [[1, 2]] });
    declareSegments(dataset, 310);
    const segDisplaySet = storeSeg(dataset);
    const sizeBefore = cache.getCacheSize();

    await segDisplaySet.load({});
    expect(cache.getCacheSize()).toBeGreaterThan(sizeBefore);
    service.remove(segDisplaySet.displaySetInstanceUID);

    expect(cache.getCacheSize()).toBe(sizeBefore);
  });

  it('releases the frames of every read when a later read is aborted', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 300: [[1, 2]] });
    declareSegments(dataset, 310);
    const segDisplaySet = storeSeg(dataset);
    const sizeBefore = cache.getCacheSize();
    const controller = new AbortController();

    const load = segDisplaySet.load({
      signal: controller.signal,
      // Each of the two reads decodes both frames: abort in the second read.
      onProgress: ({ loaded, total }) => loaded > total / 2 && controller.abort(),
    });

    await expect(load).rejects.toMatchObject({ name: 'AbortError' });
    expect(service.getSegmentation(segDisplaySet.displaySetInstanceUID)).toBeUndefined();
    expect(cache.getCacheSize()).toBe(sizeBefore);
  });
});

describe('SEG load', () => {
  it('adds nothing and releases the decoded frames when it is aborted, and runs again later', async () => {
    const segDisplaySet = await storedSegDisplaySet();
    const id = segDisplaySet.displaySetInstanceUID;
    const sizeBefore = cache.getCacheSize();
    const controller = new AbortController();

    const load = segDisplaySet.load({
      signal: controller.signal,
      // Abort once every frame is decoded: the adapter then builds the frames.
      onProgress: ({ loaded, total }) => loaded === total && controller.abort(),
    });

    await expect(load).rejects.toMatchObject({ name: 'AbortError' });
    expect(service.getSegmentation(id)).toBeUndefined();
    expect(cache.getCacheSize()).toBe(sizeBefore);

    await segDisplaySet.load({});
    expect(service.getSegmentation(id)).toBeDefined();
  });

  it('loads over the part of a split series that holds the referenced images', async () => {
    catalog.unshift({
      displaySetInstanceUID: 'localizer-ds',
      SeriesInstanceUID: CT_SERIES,
      imageIds: ['localizer:0'],
      instances: [{ SOPInstanceUID: '1.2.3.4.40', SeriesInstanceUID: CT_SERIES }],
    } as unknown as AppTypes.DisplaySet);
    const segDisplaySet = await storedSegDisplaySet();

    expect(segDisplaySet.resolveReferences()).toEqual(['ct-ds']);
    await segDisplaySet.load({});
    expect(service.getImport(segDisplaySet.displaySetInstanceUID)).toMatchObject({
      referencedDisplaySetInstanceUID: 'ct-ds',
      collectionId: segDisplaySet.displaySetInstanceUID,
    });
  });

  it('does not choose between two display sets that hold the referenced images', async () => {
    const segDisplaySet = await storedSegDisplaySet();
    catalog.splice(
      0,
      1,
      {
        ...ctDisplaySet,
        displaySetInstanceUID: 'first-part',
        instances: ctDisplaySet.instances.slice(0, 2),
      } as unknown as AppTypes.DisplaySet,
      {
        ...ctDisplaySet,
        displaySetInstanceUID: 'last-part',
        instances: ctDisplaySet.instances.slice(2),
      } as unknown as AppTypes.DisplaySet
    );

    expect(segDisplaySet.referencedDisplaySetInstanceUID).toBeUndefined();
    await expect(segDisplaySet.load({})).rejects.toThrow('references images in 2 display sets');
    expect(service.getSegmentation(segDisplaySet.displaySetInstanceUID)).toBeUndefined();
  });
});

describe('Load, edit and save', () => {
  beforeEach(() => {
    // The archive takes uncompressed frames, which the stand-in image loader can read.
    const store = { transferSyntaxUID: EXPLICIT_VR_LITTLE_ENDIAN };
    extensionManager.getDataSourceDefinition = () =>
      ({ configuration: { segmentation: { store } } }) as never;
  });

  /** Paints a voxel as a brush does. */
  function paint(segmentationId: string, segmentIndex: number, voxel: [number, number]) {
    setVoxels(segmentationId, segmentIndex, [voxel]);
    const { triggerSegmentationDataModified } = cstSegmentation.triggerSegmentationEvents;
    triggerSegmentationDataModified(segmentationId, [voxel[0]], segmentIndex);
  }

  /** Answers the save dialog: the series that it offers to extend, or a new one. */
  function answerDialog({ newSeries = false } = {}) {
    const { createReportDialogPrompt } = jest.requireMock('@ohif/extension-default');
    createReportDialogPrompt.mockImplementation(async ({ predecessorImageId }) => ({
      value: 'Edited',
      dataSourceName: 'dicomweb',
      series: newSeries ? undefined : predecessorImageId,
      action: 1,
    }));
  }

  /** Stores a dataset as `createReportStore` does: with an image id, and as a row of the catalog. */
  async function archive(dataset: Record<string, unknown>) {
    const imageId = `segtest:${dataset.SOPInstanceUID}/frames/1`;
    Object.defineProperty(dataset, 'imageId', { value: imageId, configurable: true });
    storeSeg(dataset).dataSourceName = 'dicomweb';
    return { kind: 'stored', instance: dataset };
  }

  /** What opening each row shows: a loaded segmentation, or undefined for the row itself. */
  const resolveOpen = (...rows: AppTypes.DisplaySet[]) => rows.map(row => row.resolveOpen());

  const predecessorOf = (dataset: Record<string, unknown>) => {
    const [document] = itemsOf(dataset.PredecessorDocumentsSequence);
    const [series] = itemsOf(document?.ReferencedSeriesSequence);
    return itemsOf(series?.ReferencedSOPSequence)[0]?.ReferencedSOPInstanceUID;
  };

  it('saves each revision as a new instance that names the one before, and opens the original again', async () => {
    const original = await labelmapSeg({ 1: [[0, 0]], 2: [[2, 1]] });
    const originalFrames = framesOf(original);
    await archive(original);
    const [row] = catalog.slice(-1);
    const id = row.displaySetInstanceUID;
    await row.load({});
    service.unlockSegmentation(id);
    answerDialog();
    const actions = getActions({ runCommand: () => archive });
    const store = async () => (await actions.storeSegmentation({ segmentationId: id })) as never;

    paint(id, 1, [1, 2]);
    const { instance: first } = (await store()) as { instance: Record<string, unknown> };
    expect(service.getSaveState(id)).toMatchObject({
      dirty: false,
      saved: { SOPInstanceUID: first.SOPInstanceUID },
    });
    service.setSegmentLabel(id, 2, 'Renamed');
    expect(service.getSaveState(id).dirty).toBe(true);
    const { instance: second } = (await store()) as { instance: Record<string, unknown> };

    const uids = [original, first, second].map(dataset => dataset.SOPInstanceUID);
    expect(new Set(uids).size).toBe(3);
    expect([first, second].map(predecessorOf)).toEqual(uids.slice(0, 2));
    // The dialog offered the series of the one before, and each revision joined it.
    expect(first.SeriesInstanceUID).toBe(original.SeriesInstanceUID);
    expect(second.SeriesInstanceUID).toBe(original.SeriesInstanceUID);
    expect(service.getSaveState(id)).toMatchObject({
      dirty: false,
      saved: { SOPInstanceUID: second.SOPInstanceUID },
    });
    // It is the same segmentation all along, still that of the row.
    expect(service.getSegmentations().map(item => item.segmentationId)).toEqual([id]);
    expect(row.isLoaded).toBe(true);
    // The rows of its revisions open it too, also with an edit since.
    const [firstRow, revision] = catalog.slice(-2);
    paint(id, 1, [2, 2]);
    expect(resolveOpen(row, firstRow, revision)).toEqual([undefined, id, id]);
    expect(resolveOpen({ ...revision, dataSourceName: 'archive-2' })).toEqual([undefined]);
    expect(revision.isLoaded).toBe(false);

    // Deleted, the row loads the stored original, and the last revision holds the edits.
    expect(framesOf(original)).toEqual(originalFrames);
    expect(service.remove(id)).toBe(true);
    expect(row.isLoaded).toBe(false);
    expect(resolveOpen(row, firstRow, revision)).toEqual([undefined, undefined, undefined]);
    await Promise.all([row.load({}), revision.load({})]);
    const revisionId = revision.displaySetInstanceUID;
    expect(cstSegmentation.get(id).isReadOnly).toBe(true);
    expect(service.getSegmentation(id).segments[2].label).toBe('Segment 2');
    expect(service.getSegmentation(revisionId).segments[2].label).toBe('Renamed');
    expect([id, revisionId].map(each => voxelsOf(each, 1)[1])).toEqual([
      [0, 0, 0, 0],
      [0, 0, 1, 0],
    ]);
  });

  it('starts a new series without a predecessor when the user asks for one, and follows that one next', async () => {
    const original = await labelmapSeg({ 1: [[0, 0]] });
    await archive(original);
    const [row] = catalog.slice(-1);
    const segmentationId = row.displaySetInstanceUID;
    await row.load({});
    service.unlockSegmentation(segmentationId);
    const actions = getActions({ runCommand: () => archive });

    answerDialog({ newSeries: true });
    const { instance: first } = (await actions.storeSegmentation({ segmentationId })) as never as {
      instance: Record<string, unknown>;
    };
    answerDialog();
    const { instance: second } = (await actions.storeSegmentation({ segmentationId })) as never as {
      instance: Record<string, unknown>;
    };

    expect(first.SeriesInstanceUID).not.toBe(original.SeriesInstanceUID);
    expect(predecessorOf(first)).toBeUndefined();
    expect(second.SeriesInstanceUID).toBe(first.SeriesInstanceUID);
    expect(predecessorOf(second)).toBe(first.SOPInstanceUID);
  });

  it('does not read the file again over the edits when the row is opened again', async () => {
    const row = await storedSegDisplaySet();
    const id = row.displaySetInstanceUID;
    await row.load({});
    service.unlockSegmentation(id);
    paint(id, 1, [1, 2]);
    const edited = voxelsOf(id, 1);
    const [dataSource] = extensionManager.getActiveDataSource();
    const getImageIds = jest.spyOn(dataSource, 'getImageIdsForInstance');

    await row.load({});

    expect(getImageIds).not.toHaveBeenCalled();
    expect(voxelsOf(id, 1)).toEqual(edited);
    expect(cstSegmentation.get(id).isReadOnly).toBe(false);
    expect(service.getSaveState(id)).toEqual({ dirty: true });
  });

  it.each(['a loaded SEG', 'a segmentation made here'])(
    'counts %s as saved with the confirmed instance only, not after a download or a failure',
    async kind => {
      let segmentationId: string;
      if (kind === 'a loaded SEG') {
        const row = await storedSegDisplaySet();
        segmentationId = row.displaySetInstanceUID;
        await row.load({});
        service.unlockSegmentation(segmentationId);
      } else {
        segmentationId = await paintedSegmentation({ 1: [[0, 0]] });
      }
      paint(segmentationId, 1, [0, 1]);
      const confirmed = {
        StudyInstanceUID: STUDY,
        SeriesInstanceUID: '1.2.3.4.50',
        SOPInstanceUID: '1.2.3.4.50.1',
        imageId: 'segtest:1.2.3.4.50.1/frames/1',
      };
      const results = [
        () => Promise.resolve({ kind: 'download' }),
        () => Promise.reject(new Error('STOW failed')),
        () => {
          // The viewer holds the revision when its store is confirmed.
          catalog.push({
            ...confirmed,
            dataSourceName: 'dicomweb',
            displaySetInstanceUID: 'revision',
          } as never);
          return Promise.resolve({ kind: 'stored', instance: confirmed });
        },
      ];
      const storeFn = jest.fn(() => results.shift()());
      const actions = getActions({ runCommand: () => storeFn });
      answerDialog({ newSeries: true });
      const store = () => actions.storeSegmentation({ segmentationId }).catch(error => error);

      await expect(store()).resolves.toEqual({ kind: 'download' });
      expect(service.getSaveState(segmentationId)).toEqual({ dirty: true });

      await expect(store()).resolves.toMatchObject({ message: 'STOW failed' });
      expect(service.getSaveState(segmentationId)).toEqual({ dirty: true });

      await expect(store()).resolves.toEqual({ kind: 'stored', instance: confirmed });
      const { imageId, ...identity } = confirmed;
      expect(service.getSaveState(segmentationId)).toEqual({
        dirty: false,
        saved: { ...identity, dataSourceName: 'dicomweb', savedAt: expect.any(Number) },
      });
      expect(service.hasUnsavedChanges()).toBe(false);
      expect(service.getSegmentation(segmentationId).predecessorImageId).toBe(imageId);
      // The generated SEG of each attempt was given to the store function.
      expect(storeFn).toHaveBeenCalledTimes(3);
    }
  );
});

describe('LABELMAP padding and segment zero', () => {
  it('describes the zero pixels it writes, without listing background as a finding', async () => {
    const id = await paintedSegmentation({ 1: [[0, 0]] });
    const { stored } = await storedAs(id, LABELMAP_SEG_SOP_CLASS_UID);
    expect(Number(stored.PixelPaddingValue)).toBe(0);
    expect(
      itemsOf(stored.SegmentSequence).find(segment => Number(segment.SegmentNumber) === 0)
    ).toMatchObject({ SegmentLabel: 'Background' });
    const loaded = storeSeg(stored);
    await loaded.load({});
    expect(Object.keys(service.getSegmentation(loaded.displaySetInstanceUID).segments)).toEqual([
      '1',
    ]);
  });

  it.each([undefined, 2])('preserves a real segment zero with padding %s', async padding => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 2: [[0, 1]] });
    const [one, two] = itemsOf(dataset.SegmentSequence).filter(
      row => Number(row.SegmentNumber) > 0
    );
    dataset.SegmentSequence = [
      {
        ...one,
        SegmentNumber: 0,
        SegmentLabel: 'Organ',
        TrackingID: 'zero',
        TrackingUID: '2.25.18',
      },
      one,
      { ...two, SegmentLabel: 'Other' },
    ];
    if (padding === undefined) {
      delete dataset.PixelPaddingValue;
    } else {
      dataset.PixelPaddingValue = padding;
    }
    const displaySet = storeSeg(dataset);
    await displaySet.load({});
    const id = displaySet.displaySetInstanceUID;
    service.unlockSegmentation(id);
    const rows = Object.values(service.getSegmentation(id).segments);
    const organ = rows.find(segment => segment.label === 'Organ');
    expect(organ).toBeDefined();
    expect(rows.some(segment => segment.label === 'Other')).toBe(padding === undefined);
    expect(voxelsOf(id, organ.segmentIndex)[0]).toEqual([0, 0, 1, 1]);
    for (const sopClassUID of [LABELMAP_SEG_SOP_CLASS_UID, BITMAP_SEG_SOP_CLASS_UID]) {
      const { stored } = await storedAs(id, sopClassUID);
      if (sopClassUID === LABELMAP_SEG_SOP_CLASS_UID) {
        const background = itemsOf(stored.SegmentSequence).find(
          row => Number(row.SegmentNumber) === 0
        );
        expect(background.SegmentLabel).toBe(padding === undefined ? 'Background' : 'Other');
      }
      const item = itemsOf(stored.SegmentSequence).find(segment => segment.TrackingID === 'zero');
      expect(item).toMatchObject({ SegmentLabel: 'Organ', TrackingUID: '2.25.18' });
      const loaded = storeSeg(stored);
      await loaded.load({});
      expect(voxelsOf(loaded.displaySetInstanceUID, Number(item.SegmentNumber))[0]).toEqual([
        0, 0, 1, 1,
      ]);
    }
  });
});

describe('SEG re-encoding', () => {
  it('retains a loaded CIELab color exactly unless the user edits the color', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]] });
    const original = [52719, 61944, 32975];
    const [first] = itemsOf(dataset.SegmentSequence);
    first.RecommendedDisplayCIELabValue = original;
    const loaded = storeSeg(dataset);
    await loaded.load({});
    const id = loaded.displaySetInstanceUID;
    service.unlockSegmentation(id);
    const color = async (uid: string) => {
      const { stored } = await storedAs(id, uid);
      return itemsOf(stored.SegmentSequence)[0].RecommendedDisplayCIELabValue;
    };
    for (const uid of [LABELMAP_SEG_SOP_CLASS_UID, BITMAP_SEG_SOP_CLASS_UID]) {
      expect(await color(uid)).toEqual(original);
    }
    expect(service.setSegmentColor(undefined, id, 1, [27, 203, 220, 255])).toBe(true);
    const changed = await color(LABELMAP_SEG_SOP_CLASS_UID);
    expect(changed).not.toEqual(original);
    expect(await color(BITMAP_SEG_SOP_CLASS_UID)).toEqual(changed);
    expect(first.RecommendedDisplayCIELabValue).toEqual(original);
  });

  it('references a single source image exactly once', async () => {
    const id = await paintedSegmentation({ 1: [[0, 0]] });
    for (const uid of [LABELMAP_SEG_SOP_CLASS_UID, BITMAP_SEG_SOP_CLASS_UID]) {
      const { stored } = await storedAs(id, uid);
      const references = itemsOf(stored.ReferencedSeriesSequence).flatMap(item =>
        itemsOf(item.ReferencedInstanceSequence)
      );
      expect(references.map(ref => ref.ReferencedSOPInstanceUID)).toEqual([sopOf(0)]);
    }
  });
});

describe('SEG release by DisplaySetService', () => {
  let displaySetService: DisplaySetService;

  /** A SEG row in the real catalog; the stand-in data source serves the dataset. */
  function addRow(
    dataset: Record<string, unknown>,
    displaySetInstanceUID = `seg-ds-${dataset.SOPInstanceUID}`
  ) {
    storedSegs.set(dataset.SOPInstanceUID as string, dataset);
    const row = {
      displaySetInstanceUID,
      instance: dataset,
      instances: [dataset],
      handler: 'segmentation',
    } as unknown as AppTypes.DisplaySet;
    extendSegDisplaySet(row, { servicesManager, extensionManager });
    displaySetService.addDisplaySets(row);
    return row;
  }

  /** Paints a voxel as a brush does, which is an unsaved change. */
  function paint(segmentationId: string, slice: number, voxel: number) {
    const frames = cstSegmentation.getLabelmapImageIds(segmentationId);
    cache.getImage(frames[slice]).voxelManager.getWritableScalarData()[voxel] = 1;
    cstSegmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      segmentationId,
      undefined,
      1
    );
  }

  beforeEach(() => {
    displaySetService = new DisplaySetService();
    // The handler, the commands and the segmentation service read this catalog.
    (servicesManager.services as Record<string, unknown>).displaySetService = displaySetService;
    displaySetService.addDisplaySets({
      ...ctDisplaySet,
      imageIds: [...sourceIds],
      instances: ctDisplaySet.instances.map(instance => ({ ...instance })),
    } as unknown as AppTypes.DisplaySet);
  });

  afterEach(() => {
    displaySetService.onModeExit();
  });

  it.each(['opened', 'loaded'])(
    'closes the %s SEG of a removed row with its frames, and loads it when the row is back',
    async state => {
      const row = addRow(await labelmapSeg({ 1: [[0, 0]], 2: [[2, 1]] }));
      const id = row.displaySetInstanceUID;
      await displaySetService.load(id);
      if (state === 'loaded') {
        service.unlockSegmentation(id);
      }
      const frames = cstSegmentation.getLabelmapImageIds(id);

      displaySetService.deleteDisplaySet(id);

      expect(service.getSegmentation(id)).toBeUndefined();
      expect(service.getImport(id)).toBeUndefined();
      expect(collections.get(id)).toBeUndefined();
      frames.forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
      expect(row.isLoaded).toBe(false);

      displaySetService.addDisplaySets(row);
      expect(row.isLoaded).toBe(false);
      await displaySetService.load(id);
      expect(row.isLoaded).toBe(true);
      expect(cstSegmentation.get(id).isReadOnly).toBe(true);
    }
  );

  it('keeps the unsaved changes of a removed row, and gives them to the row of the same instance', async () => {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 2: [[2, 1]] });
    const row = addRow(dataset);
    const id = row.displaySetInstanceUID;
    await displaySetService.load(id);
    service.unlockSegmentation(id);
    paint(id, 1, 3);
    const edited = voxelsOf(id, 1);
    expect(edited[1][3]).toBe(1);

    displaySetService.deleteDisplaySet(id);

    expect(service.hasUnsavedChanges()).toBe(true);
    expect(voxelsOf(id, 1)).toEqual(edited);
    // The grid keeps the edits on screen while the row that left says it has them.
    expect(row.isLoaded).toBe(true);

    // Another instance under the id cannot take the place of the edits.
    const other = addRow(await labelmapSeg({ 1: [[2, 3]] }), id);
    expect(other.isLoaded).toBe(false);
    await expect(displaySetService.load(id)).rejects.toThrow('already exists');
    expect(voxelsOf(id, 1)).toEqual(edited);
    displaySetService.deleteDisplaySet(id);

    // The same instance in a new row shows them, without a read of the file.
    const back = addRow(dataset);
    expect(back.isLoaded).toBe(true);
    await displaySetService.load(id);
    expect(voxelsOf(id, 1)).toEqual(edited);

    // Saved, they leave with that row.
    service.beginSave(id).confirm({ SOPInstanceUID: '1.2.3' });
    displaySetService.deleteDisplaySet(id);
    expect(service.getSegmentation(id)).toBeUndefined();
  });

  it('gives a later row under the same id its own SEG, not the one of the row it replaced', async () => {
    const id = 'seg-ds-reused';
    const first = addRow(await labelmapSeg({ 1: [[0, 0]] }), id);
    await displaySetService.load(id);
    const firstFrames = cstSegmentation.getLabelmapImageIds(id);

    // Another SEG under the same id: its segment is on the last slice.
    const second = addRow(await labelmapSeg({ 1: [[2, 3]] }), id);

    expect(service.getSegmentation(id)).toBeUndefined();
    firstFrames.forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
    expect(first.isLoaded).toBe(false);
    expect(second.isLoaded).toBe(false);

    await displaySetService.load(id);

    expect(second.isLoaded).toBe(true);
    expect(first.isLoaded).toBe(false);
    expect(service.getImport(id).SOPInstanceUID).toBe(second.SOPInstanceUID);
    expect(voxelsOf(id, 1)).toEqual([
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 1],
    ]);
  });

  it('keeps the SEG of the row that replaced an older one when the older row is released again', async () => {
    const id = 'seg-ds-reused';
    const first = addRow(await labelmapSeg({ 1: [[0, 0]] }), id);
    await displaySetService.load(id);
    const second = addRow(await labelmapSeg({ 1: [[2, 3]] }), id);
    await displaySetService.load(id);
    const current = service.getSegmentation(id);
    const frames = cstSegmentation.getLabelmapImageIds(id);

    first.release();
    // A spread of the current row is another object: not the owner either.
    ({ ...second }).release();
    // A row of another catalog under the same id, which never loaded.
    const other = {
      displaySetInstanceUID: id,
      instance: second.instance,
      instances: [second.instance],
      handler: 'segmentation',
    } as unknown as AppTypes.DisplaySet;
    extendSegDisplaySet(other, { servicesManager, extensionManager });
    const otherCatalog = new DisplaySetService();
    otherCatalog.addDisplaySets(other);
    otherCatalog.onModeExit();

    expect(service.getSegmentation(id)).toBe(current);
    expect(second.isLoaded).toBe(true);
    expect(other.isLoaded).toBe(false);
    frames.forEach(frame => expect(cache.getImage(frame)).toBeDefined());
  });

  it('closes the SEG at session end after the segmentation service exited first, and keeps a drawn segmentation', async () => {
    const row = addRow(await labelmapSeg({ 1: [[0, 0]] }));
    const id = row.displaySetInstanceUID;
    await displaySetService.load(id);
    const frames = cstSegmentation.getLabelmapImageIds(id);
    const drawn = await paintedSegmentation({ 1: [[1, 1]] });
    const drawnFrames = cstSegmentation.getLabelmapImageIds(drawn);

    // At mode exit the services exit in reverse order: segmentation first.
    service.destroy();
    displaySetService.onModeExit();

    expect(service.getSegmentation(id)).toBeUndefined();
    expect(service.getImport(id)).toBeUndefined();
    expect(collections.get(id)).toBeUndefined();
    frames.forEach(frame => expect(cache.getImage(frame)).toBeUndefined());
    expect(service.getSegmentation(drawn)).toBeDefined();
    drawnFrames.forEach(frame => expect(cache.getImage(frame)).toBeDefined());
  });

  /** Nothing of a SEG under the id: no segmentation, import or frames. */
  function expectNothingLoaded(id: string, cacheSize: number) {
    expect(service.getSegmentation(id)).toBeUndefined();
    expect(service.getImport(id)).toBeUndefined();
    expect(cache.getCacheSize()).toBe(cacheSize);
  }

  describe('a direct load, which has no signal from the catalog', () => {
    it.each<[string, (id: string) => void]>([
      ['is removed', id => displaySetService.deleteDisplaySet(id)],
      ['leaves with the session', () => displaySetService.onModeExit()],
    ])('adds nothing when its row %s, and the row loads when it is back', async (_, leave) => {
      const row = addRow(await labelmapSeg({ 1: [[0, 0]] }));
      const id = row.displaySetInstanceUID;
      const rows = [...displaySetService.getActiveDisplaySets()];
      const sizeBefore = cache.getCacheSize();
      const added = jest.fn();
      service.subscribe(service.EVENTS.SEGMENTATION_ADDED, added);

      // The row leaves when the one frame is decoded: after the last wait of
      // the load, before the SEG would be added.
      const load = row.load({ onProgress: ({ loaded, total }) => loaded === total && leave(id) });

      await expect(load).rejects.toMatchObject({ name: 'AbortError' });
      expect(added).not.toHaveBeenCalled();
      expectNothingLoaded(id, sizeBefore);
      expect(row.isLoaded).toBe(false);
      displaySetService.addDisplaySets(...rows);
      await displaySetService.load(id);
      expect(row.isLoaded).toBe(true);
    });

    it('stops when another row takes the id, which then loads its own SEG', async () => {
      const id = 'seg-ds-reused';
      const revised = await labelmapSeg({ 1: [[2, 3]] });
      // Two frames: the row is replaced once the first one is decoded.
      const first = addRow(await labelmapSeg({ 1: [[0, 0]], 2: [[2, 1]] }), id);
      const sizeBefore = cache.getCacheSize();
      const added = jest.fn();
      service.subscribe(service.EVENTS.SEGMENTATION_ADDED, added);
      const decoded: unknown[] = [];
      let second: AppTypes.DisplaySet | undefined;

      const load = first.load({
        onProgress: ({ loaded }) => {
          decoded.push(loaded);
          second ??= addRow(revised, id);
        },
      });

      await expect(load).rejects.toMatchObject({ name: 'AbortError' });
      expect(decoded).toEqual([1]);
      expect(added).not.toHaveBeenCalled();
      expectNothingLoaded(id, sizeBefore);
      await displaySetService.load(id);
      expect(second.isLoaded).toBe(true);
      expect(first.isLoaded).toBe(false);
      expect(voxelsOf(id, 1)).toEqual([
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 1],
      ]);
    });

    it('adds nothing when a listener of the addition removes its row', async () => {
      const row = addRow(await labelmapSeg({ 1: [[0, 0]] }));
      const id = row.displaySetInstanceUID;
      const sizeBefore = cache.getCacheSize();
      // Removing the row during the notification must release the new import immediately.
      const { unsubscribe } = service.subscribe(service.EVENTS.SEGMENTATION_ADDED, () =>
        displaySetService.deleteDisplaySet(id)
      );

      await expect(row.load({})).rejects.toMatchObject({ name: 'AbortError' });
      unsubscribe();

      expectNothingLoaded(id, sizeBefore);
    });

    it('of a row that left the catalog is refused before it reads anything', async () => {
      const row = addRow(await labelmapSeg({ 1: [[0, 0]] }));
      const id = row.displaySetInstanceUID;
      displaySetService.deleteDisplaySet(id);
      const [dataSource] = extensionManager.getActiveDataSource();
      const getImageIds = jest.spyOn(dataSource, 'getImageIdsForInstance');

      await expect(row.load({})).rejects.toMatchObject({ name: 'AbortError' });

      expect(getImageIds).not.toHaveBeenCalled();
      expectNothingLoaded(id, cache.getCacheSize());
    });

    it('loads the row that its handler extended only: a spread copy or a detached load cannot load into the row that holds the id', async () => {
      const id = 'seg-ds-reused';
      const revised = await labelmapSeg({ 1: [[2, 3]] });
      const first = addRow(await labelmapSeg({ 1: [[0, 0]] }), id);
      const sizeBefore = cache.getCacheSize();
      const { load } = first;
      // A spread takes the id. Its fields are values read from `first`, and
      // its functions are those of `first`: it is not a display set of its own.
      const copy = { ...first } as AppTypes.DisplaySet;
      displaySetService.addDisplaySets(copy);

      await expect(copy.load({})).rejects.toMatchObject({ name: 'AbortError' });
      await expect(load({})).rejects.toMatchObject({ name: 'AbortError' });
      expectNothingLoaded(id, sizeBefore);

      // A row that the handler extended takes the id and loads its own SEG.
      const second = addRow(revised, id);
      await expect(load({})).rejects.toMatchObject({ name: 'AbortError' });
      await second.load({});
      expect(second.isLoaded).toBe(true);
      expect(voxelsOf(id, 1)).toEqual([
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 1],
      ]);
    });
  });
});

describe('segment 256 painted in a loaded 8-bit SEG', () => {
  /** A stored SEG of 255 segments, so that every 8-bit label is taken. Three have voxels. */
  async function loadFullSeg() {
    const dataset = await labelmapSeg({ 1: [[0, 0]], 2: [[0, 1]], 255: [[2, 3]] });
    declareSegments(dataset, 255);
    const displaySet = storeSeg(dataset);
    await displaySet.load({});
    const id = displaySet.displaySetInstanceUID;
    expect(service.unlockSegmentation(id)).toBe(true);
    return id;
  }
  const slices = (id: string, segments: number[]) =>
    Object.fromEntries(segments.map(index => [index, voxelsOf(id, index)]));
  /** As the brush and the tools store a mask: on the first source image, all of it. */
  const paintFirstSlice = (id: string, segmentIndex: number) =>
    cstSegmentation.modifySegment(cstSegmentation.get(id).segment(segmentIndex), 'add', {
      grid: { imageIds: [sourceIds[0]] },
      data: new Uint8Array(ROWS * COLUMNS).fill(1),
    });
  const EMPTY = [0, 0, 0, 0];

  it.each([
    ['LABELMAP', LABELMAP_SEG_SOP_CLASS_UID],
    ['BINARY', BITMAP_SEG_SOP_CLASS_UID],
  ])(
    'saves it as %s and loads it back next to locked and replaced segments',
    async (_, sopClass) => {
      const id = await loadFullSeg();
      service.setSegmentLocked(id, 1, true);
      const before = slices(id, [1, 2, 255]);

      expect(service.addSegment(id)).toBe(256);
      const { labelmaps, segmentBindings } =
        service.getSegmentation(id).representationData.Labelmap;
      // No 8-bit frame can hold the number itself: it would be stored as 0.
      expect(segmentBindings[256].labelValue).toBeLessThan(256);
      expect(segmentBindings[256].labelmapId).not.toBe(segmentBindings[255].labelmapId);
      expect(Object.keys(labelmaps)).toHaveLength(2);
      expect(slices(id, [1, 2, 255])).toEqual(before);
      expect(service.getSaveState(id).dirty).toBe(true);

      expect(await paintFirstSlice(id, 256)).toBe(true);
      const painted = {
        // The lock keeps its voxel. The unlocked one gives its voxel up, the default for overlaps.
        1: before[1],
        2: [EMPTY, EMPTY, EMPTY],
        255: before[255],
        256: [[0, 1, 1, 1], EMPTY, EMPTY],
      };
      const segments = [1, 2, 255, 256];
      expect(slices(id, segments)).toEqual(painted);

      const history = csUtilities.HistoryMemo.DefaultHistoryMemo;
      history.undo();
      expect(slices(id, [1, 2, 255])).toEqual(before);
      history.redo();
      expect(slices(id, segments)).toEqual(painted);

      const { dataset, stored } = await storedAs(id, sopClass);
      expect(stored.SOPClassUID).toBe(sopClass);
      expect(numbersOf(stored).filter(Boolean)).toEqual(range(1, 256));
      const saved = storeSeg(dataset);
      await saved.load({});
      const savedId = saved.displaySetInstanceUID;
      expect(slices(savedId, segments)).toEqual(painted);
      expect(cstSegmentation.state.getSegmentation(savedId).segments[256].label).toBe(
        'Segment 256'
      );

      // And again, from the loaded revision.
      service.unlockSegmentation(savedId);
      const again = storeSeg((await storedAs(savedId, sopClass)).dataset);
      await again.load({});
      expect(slices(again.displaySetInstanceUID, segments)).toEqual(painted);
    }
  );

  it('keeps an overlap with a locked segment in layers of their own, through a save', async () => {
    const id = await loadFullSeg();
    const before = slices(id, [1, 2, 255]);
    service.setSegmentLocked(id, 1, true);
    service.addSegment(id);
    expect(
      await cstSegmentation.modifySegment(
        cstSegmentation.get(id).segment(256),
        'add',
        { grid: { imageIds: [sourceIds[0]] }, data: new Uint8Array(ROWS * COLUMNS).fill(1) },
        { overwriteMode: 'none' }
      )
    ).toBe(true);
    const overlapping = slices(id, [1, 2, 255, 256]);
    expect(overlapping).toEqual({ ...before, 256: overlapping[256] });
    expect(overlapping[256][0].slice(1)).toEqual([1, 1, 1]);

    // A LABELMAP frame has one segment per voxel, so the save changes to BINARY.
    const { dataset, stored } = await storedAs(id, LABELMAP_SEG_SOP_CLASS_UID);
    expect(stored.SOPClassUID).toBe(BITMAP_SEG_SOP_CLASS_UID);
    const saved = storeSeg(dataset);
    await saved.load({});
    expect(slices(saved.displaySetInstanceUID, [1, 2, 255, 256])).toEqual(overlapping);
  });

  it('comes back with its voxels after Undo of its deletion, and leaves with its layer', async () => {
    const id = await loadFullSeg();
    service.addSegment(id);
    await paintFirstSlice(id, 256);
    const painted = slices(id, [1, 2, 255, 256]);
    const history = csUtilities.HistoryMemo.DefaultHistoryMemo;

    expect(service.removeSegment(id, 256)).toBe(true);
    expect(service.getSegmentation(id).segments[256]).toBeUndefined();
    expect(
      numbersOf((await storedAs(id, LABELMAP_SEG_SOP_CLASS_UID)).stored).filter(Boolean)
    ).toEqual(range(1, 255));
    history.undo();
    expect(slices(id, [1, 2, 255, 256])).toEqual(painted);
    history.redo();
    // The number is free again, and a new segment there starts empty.
    expect(service.addSegment(id)).toBe(256);
    expect(voxelsOf(id, 256)).toEqual([EMPTY, EMPTY, EMPTY]);
    expect(slices(id, [1, 2, 255])).toEqual({ 1: painted[1], 2: painted[2], 255: painted[255] });
  });

  it('takes a free label of the loaded layer first, which no voxel has', async () => {
    const displaySet = storeSeg(await labelmapSeg({ 1: [[0, 0]], 3: [[2, 1]] }));
    await displaySet.load({});
    const id = displaySet.displaySetInstanceUID;
    service.unlockSegmentation(id);
    const before = slices(id, [1, 3]);

    expect(service.addSegment(id, { segmentIndex: 256 })).toBe(256);
    expect(voxelsOf(id, 256)).toEqual([EMPTY, EMPTY, EMPTY]);
    expect(layerValuesOf(id)).toHaveLength(1);
    setVoxels(id, 256, [[1, 2]]);
    const saved = storeSeg((await storedAs(id, LABELMAP_SEG_SOP_CLASS_UID)).dataset);
    await saved.load({});
    expect(slices(saved.displaySetInstanceUID, [1, 3, 256])).toEqual({
      ...before,
      256: [EMPTY, [0, 0, 1, 0], EMPTY],
    });
  });
});
