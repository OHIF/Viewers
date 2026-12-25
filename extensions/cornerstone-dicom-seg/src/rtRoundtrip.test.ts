/**
 * RTSTRUCT load and save against the installed Cornerstone 6: the real RT
 * loader, OHIF's SegmentationService, the real segmentation and annotation
 * stores and the real RTSTRUCT writer of the adapters. Every saved RTSTRUCT
 * is written as a Part 10 file and read back with dcmjs. Only the metadata of
 * four source images and the data source are stand-ins.
 */
import dcmjs from 'dcmjs';
import { cache, metaData } from '@cornerstonejs/core';
import {
  annotation,
  collections,
  segmentation as cstSegmentation,
  utilities as cstUtilities,
} from '@cornerstonejs/tools';

import { datasetToDicomPart10Buffer } from '../../default/src/utils/dicomWriter';
import SegmentationService from '../../cornerstone/src/services/SegmentationService/SegmentationService';
import { extendRTDisplaySet } from '../../cornerstone-dicom-rt/src/getSopClassHandlerModule';
import commandsModule from './commandsModule';

jest.mock('@ohif/extension-default', () => ({
  createReportDialogPrompt: jest.fn(),
  useUIStateStore: { getState: () => ({ uiState: {}, setUIState: () => undefined }) },
}));

type Item = Record<string, any>;

const STUDY = '1.2.3.4.1';
const CT_SERIES = '1.2.3.4.2';
const FOR = '1.2.3.4.3';
const RT_SERIES = '1.2.3.4.4';
const RT_SOP = '1.2.3.4.4.1';
const CT_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.2';
const RTSS_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.481.3';
const UNKNOWN_SOP = '1.2.3.4.2.99';
const sourceIds = [0, 1, 2, 3].map(index => `ct:${index}`);
const sopOf = (index: number) => `1.2.3.4.2.${index + 1}`;
/** Slices are 2 mm apart and 2 mm thick, at z = 0, 2, 4, 6. */
let sliceGap = 2;
const zOf = (index: number) => index * sliceGap;
/** How far the slices are turned about the x axis, in degrees. */
let tilt = 0;
/** A point of a slice: `u` mm along its rows, `v` along its columns, `depth` off it. */
function onSlice(index: number, [u, v]: number[], depth = 0) {
  const [cos, sin] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)];
  const along = zOf(index) + depth;
  return [u, v * cos - along * sin, v * sin + along * cos];
}

/** The RTSTRUCT datasets that a test stored, by image id. */
const archived = new Map<string, Item>();

/** What the viewer knows of a stored RTSTRUCT, which the next revision names. */
function storedMetadata(type: string, dataset: Item) {
  switch (type) {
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
  if (archived.has(imageId)) {
    return storedMetadata(type, archived.get(imageId));
  }
  if (typeof imageId !== 'string' || !imageId.startsWith('ct:')) {
    return undefined;
  }
  const index = Number(imageId.slice(3));
  const instance = {
    SOPClassUID: CT_SOP_CLASS,
    SOPInstanceUID: sopOf(index),
    SeriesInstanceUID: CT_SERIES,
    StudyInstanceUID: STUDY,
    FrameOfReferenceUID: FOR,
    Modality: 'CT',
    InstanceNumber: index + 1,
    PatientName: 'Test^Patient',
    PatientID: 'P1',
    StudyDate: '20261221',
    StudyID: '1',
    SeriesNumber: 1,
  };
  switch (type) {
    case 'instance':
    case 'ImageData':
    case 'StudyData':
    case 'SeriesData':
      return instance;
    case 'imagePlaneModule': {
      const [x, y, z] = onSlice(index, [0, 0]);
      const columnCosines = onSlice(0, [0, 1]);
      return {
        rows: 8,
        columns: 8,
        rowCosines: [1, 0, 0],
        columnCosines,
        imageOrientationPatient: [1, 0, 0, ...columnCosines],
        imagePositionPatient: [x, y, z],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        sliceThickness: 2,
        frameOfReferenceUID: FOR,
      };
    }
    case 'generalSeriesModule':
      return { modality: 'CT', seriesInstanceUID: CT_SERIES, studyInstanceUID: STUDY };
    case 'generalStudyModule':
      return { studyInstanceUID: STUDY };
    case 'generalImageModule':
      return { sopInstanceUID: sopOf(index), instanceNumber: index + 1 };
    case 'sopCommonModule':
      return { sopInstanceUID: sopOf(index), sopClassUID: CT_SOP_CLASS };
    case 'frameModule':
      return {
        sopInstanceUID: sopOf(index),
        sopClassUID: CT_SOP_CLASS,
        frameNumber: 1,
        numberOfFrames: 1,
      };
    default:
      return undefined;
  }
}

const imageOf = (index: number) => ({
  ReferencedSOPClassUID: CT_SOP_CLASS,
  ReferencedSOPInstanceUID: sopOf(index),
});
const square = (z: number, size = 2) => [0, 0, z, size, 0, z, size, size, z, 0, size, z];
const GREEN_AS_LAB = dcmjs.data.Colors.rgb2DICOMLAB([0, 1, 0]).map(value => Math.round(value));

/**
 * A stored structure set:
 * - ROI 7 GTV: two contours with ContourNumber and AttachedContours, an
 *   AUTOMATIC generation algorithm and a volume, two observations with codes
 *   and a related observation;
 * - ROI 0 Body: a contour without an image reference, its color as CIELab
 *   only, an observation relating it to ROI 7;
 * - ROI 12 PTV: no contours;
 * - ROI 3 Isocenter: a POINT; ROI 20 Catheter: an OPEN_NONPLANAR path;
 * - ROI 21 Line: an OPEN_PLANAR contour without an image reference, related
 *   to ROI 3;
 * - ROI 30, without a name: a contour on an image the viewer does not hold;
 * - ROI 40 Offset: a contour between two images that names the farther one.
 * The frame of reference names the images 0 to 2.
 */
function storedStructureSet(): Item {
  return {
    _meta: {
      FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
      MediaStorageSOPClassUID: RTSS_SOP_CLASS,
      MediaStorageSOPInstanceUID: RT_SOP,
      TransferSyntaxUID: '1.2.840.10008.1.2.1',
      ImplementationClassUID: '1.2.3.4.9',
    },
    SOPClassUID: RTSS_SOP_CLASS,
    SOPInstanceUID: RT_SOP,
    SeriesInstanceUID: RT_SERIES,
    StudyInstanceUID: STUDY,
    PatientName: 'Test^Patient',
    PatientID: 'P1',
    Modality: 'RTSTRUCT',
    SeriesDescription: 'Plan',
    SeriesNumber: 9,
    InstanceNumber: 1,
    StructureSetLabel: 'Plan',
    StructureSetDate: '20261220',
    StructureSetTime: '101010',
    ApprovalStatus: 'APPROVED',
    ReferencedFrameOfReferenceSequence: [
      {
        FrameOfReferenceUID: FOR,
        RTReferencedStudySequence: [
          {
            ReferencedSOPClassUID: '1.2.840.10008.3.1.2.3.2',
            ReferencedSOPInstanceUID: STUDY,
            RTReferencedSeriesSequence: [
              { SeriesInstanceUID: CT_SERIES, ContourImageSequence: [0, 1, 2].map(imageOf) },
            ],
          },
        ],
      },
    ],
    StructureSetROISequence: [
      {
        ROINumber: 7,
        ReferencedFrameOfReferenceUID: FOR,
        ROIName: 'GTV',
        ROIGenerationAlgorithm: 'AUTOMATIC',
        ROIGenerationDescription: 'Model 1',
        ROIVolume: 12.5,
      },
      {
        ROINumber: 0,
        ReferencedFrameOfReferenceUID: FOR,
        ROIName: 'Body',
        ROIGenerationAlgorithm: 'SEMIAUTOMATIC',
      },
      {
        ROINumber: 12,
        ReferencedFrameOfReferenceUID: FOR,
        ROIName: 'PTV',
        ROIDescription: 'planning target',
        ROIGenerationAlgorithm: 'MANUAL',
      },
      {
        ROINumber: 3,
        ReferencedFrameOfReferenceUID: FOR,
        ROIName: 'Isocenter',
        ROIGenerationAlgorithm: 'MANUAL',
      },
      {
        ROINumber: 20,
        ReferencedFrameOfReferenceUID: FOR,
        ROIName: 'Catheter',
        ROIGenerationAlgorithm: 'MANUAL',
      },
      {
        ROINumber: 21,
        ReferencedFrameOfReferenceUID: FOR,
        ROIName: 'Line',
        ROIGenerationAlgorithm: '',
      },
      {
        ROINumber: 30,
        ReferencedFrameOfReferenceUID: FOR,
        ROIName: '',
        ROIGenerationAlgorithm: 'MANUAL',
      },
      {
        ROINumber: 40,
        ReferencedFrameOfReferenceUID: FOR,
        ROIName: 'Offset',
        ROIGenerationAlgorithm: 'MANUAL',
      },
    ],
    ROIContourSequence: [
      {
        ReferencedROINumber: 7,
        ROIDisplayColor: [255, 0, 0],
        ContourSequence: [
          {
            ContourNumber: 1,
            ContourImageSequence: [imageOf(1)],
            ContourGeometricType: 'CLOSED_PLANAR',
            NumberOfContourPoints: 4,
            ContourData: square(zOf(1)),
          },
          {
            ContourNumber: 2,
            AttachedContours: [1],
            ContourImageSequence: [imageOf(2)],
            ContourGeometricType: 'CLOSED_PLANAR',
            NumberOfContourPoints: 4,
            ContourData: square(zOf(2)),
          },
        ],
      },
      {
        ReferencedROINumber: 0,
        RecommendedDisplayCIELabValue: GREEN_AS_LAB,
        ContourSequence: [
          {
            ContourGeometricType: 'CLOSED_PLANAR',
            NumberOfContourPoints: 4,
            ContourData: square(zOf(0), 6),
          },
        ],
      },
      { ReferencedROINumber: 12, ROIDisplayColor: [0, 0, 255] },
      {
        ReferencedROINumber: 3,
        ROIDisplayColor: [255, 255, 0],
        ContourSequence: [
          {
            ContourImageSequence: [imageOf(2)],
            ContourGeometricType: 'POINT',
            NumberOfContourPoints: 1,
            ContourData: [1, 1, 4],
          },
        ],
      },
      {
        ReferencedROINumber: 20,
        ROIDisplayColor: [0, 255, 255],
        ContourSequence: [
          {
            ContourGeometricType: 'OPEN_NONPLANAR',
            NumberOfContourPoints: 4,
            ContourData: [0, 0, 0, 1, 0, 2, 1, 1, 4, 2, 1, 6],
          },
        ],
      },
      {
        ReferencedROINumber: 21,
        ROIDisplayColor: [255, 0, 255],
        ContourSequence: [
          {
            // No image named: Cornerstone places it on ct:3, a save must not claim that.
            ContourGeometricType: 'OPEN_PLANAR',
            NumberOfContourPoints: 3,
            ContourData: [0, 0, 6, 1.25, 1.5, 6, 2.5, 0.125, 6],
          },
        ],
      },
      {
        ReferencedROINumber: 30,
        ROIDisplayColor: [128, 128, 128],
        ContourSequence: [
          {
            ContourImageSequence: [
              { ReferencedSOPClassUID: CT_SOP_CLASS, ReferencedSOPInstanceUID: UNKNOWN_SOP },
            ],
            ContourGeometricType: 'CLOSED_PLANAR',
            NumberOfContourPoints: 3,
            ContourData: [0, 0, 6, 1, 0, 6, 1, 1, 6],
          },
        ],
      },
      {
        ReferencedROINumber: 40,
        ROIDisplayColor: [10, 20, 30],
        ContourSequence: [
          {
            // At z = 2.4, nearer ct:1 (z = 2), but stored as drawn on ct:2.
            ContourImageSequence: [imageOf(2)],
            ContourGeometricType: 'CLOSED_PLANAR',
            NumberOfContourPoints: 3,
            ContourData: [0, 0, 2.4, 1, 0, 2.4, 1, 1, 2.4],
          },
        ],
      },
    ],
    RTROIObservationsSequence: [
      {
        ObservationNumber: 3,
        ReferencedROINumber: 7,
        ROIObservationLabel: 'gtv',
        RTROIInterpretedType: 'GTV',
        ROIInterpreter: 'Doe^Jane',
        RTROIIdentificationCodeSequence: [
          {
            CodeValue: '228793007',
            CodingSchemeDesignator: 'SCT',
            CodeMeaning: 'Gross tumor volume',
          },
        ],
      },
      {
        ObservationNumber: 9,
        ReferencedROINumber: 7,
        ROIObservationDescription: 'second look',
        RTROIInterpretedType: 'GTV',
        ROIInterpreter: '',
        RelatedRTROIObservationsSequence: [{ ObservationNumber: 4 }],
      },
      {
        ObservationNumber: 4,
        ReferencedROINumber: 0,
        RTROIInterpretedType: 'EXTERNAL',
        ROIInterpreter: '',
        RTRelatedROISequence: [{ ReferencedROINumber: 7, RTROIRelationship: 'ENCLOSING' }],
      },
      {
        ObservationNumber: 5,
        ReferencedROINumber: 12,
        RTROIInterpretedType: 'PTV',
        ROIInterpreter: '',
      },
      {
        ObservationNumber: 6,
        ReferencedROINumber: 3,
        RTROIInterpretedType: 'ISOCENTER',
        ROIInterpreter: '',
      },
      {
        ObservationNumber: 7,
        ReferencedROINumber: 20,
        RTROIInterpretedType: 'BRACHY_CHANNEL',
        ROIInterpreter: '',
      },
      {
        ObservationNumber: 8,
        ReferencedROINumber: 21,
        RTROIInterpretedType: 'CONTROL',
        ROIInterpreter: '',
        RTRelatedROISequence: [{ ReferencedROINumber: 3, RTROIRelationship: 'SAME' }],
      },
      {
        ObservationNumber: 10,
        ReferencedROINumber: 30,
        RTROIInterpretedType: '',
        ROIInterpreter: '',
      },
      {
        ObservationNumber: 11,
        ReferencedROINumber: 40,
        RTROIInterpretedType: 'CONTROL',
        ROIInterpreter: '',
      },
    ],
  };
}

/** A dataset written as a Part 10 file and read back, as a store or a download keeps it. */
function throughPart10(dataset: Item): Item {
  const { dict } = dcmjs.data.DicomMessage.readFile(datasetToDicomPart10Buffer(dataset));
  return dcmjs.data.DicomMetaDictionary.naturalizeDataset(dict);
}

const asArray = (value: unknown): Item[] =>
  value == null ? [] : ((Array.isArray(value) ? value : [value]) as Item[]);
const numberOf = (value: unknown) => Number(Array.isArray(value) ? value[0] : value);
const textOf = (value: unknown) => {
  const first = Array.isArray(value) ? value[0] : value;
  return first && typeof first === 'object' ? (first as Item).Alphabetic : (first ?? '');
};

/** The ROIs of a read RTSTRUCT by number: what a reader of the file sees. */
function roisOf(dataset: Item) {
  const rois = new Map<number, Item>();
  for (const item of asArray(dataset.StructureSetROISequence)) {
    rois.set(numberOf(item.ROINumber), { structureSetROI: item, observations: [] });
  }
  for (const item of asArray(dataset.ROIContourSequence)) {
    rois.get(numberOf(item.ReferencedROINumber)).roiContour = item;
  }
  for (const item of asArray(dataset.RTROIObservationsSequence)) {
    rois.get(numberOf(item.ReferencedROINumber)).observations.push(item);
  }
  return rois;
}

/** A contour as a reader of the file sees it. */
const contourOf = (item: Item) => ({
  type: item.ContourGeometricType,
  points: numberOf(item.NumberOfContourPoints),
  data: asArray(item.ContourData).map(Number),
  images: asArray(item.ContourImageSequence).map(image => image.ReferencedSOPInstanceUID),
  ...(item.ContourNumber !== undefined ? { number: numberOf(item.ContourNumber) } : {}),
  ...(item.AttachedContours !== undefined
    ? { attached: asArray(item.AttachedContours).map(Number) }
    : {}),
});
const contoursOf = (roi: Item) => asArray(roi.roiContour?.ContourSequence).map(contourOf);

/** The images that the frame of reference names, by series. */
function referencedImages(dataset: Item) {
  const result: Record<string, string[]> = {};
  for (const frame of asArray(dataset.ReferencedFrameOfReferenceSequence)) {
    for (const study of asArray(frame.RTReferencedStudySequence)) {
      for (const series of asArray(study.RTReferencedSeriesSequence)) {
        result[series.SeriesInstanceUID] = asArray(series.ContourImageSequence)
          .map(image => image.ReferencedSOPInstanceUID)
          .sort();
      }
    }
  }
  return result;
}

let catalog: AppTypes.DisplaySet[];
let service: SegmentationService;
let servicesManager: AppTypes.ServicesManager;
let extensionManager: AppTypes.ExtensionManager;
const notifications: Item[] = [];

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

beforeAll(() => {
  metaData.addProvider(sourceMetadata, 10000);
});

beforeEach(() => {
  catalog = [ctDisplaySet as unknown as AppTypes.DisplaySet];
  notifications.length = 0;
  servicesManager = {
    services: {
      displaySetService: {
        getActiveDisplaySets: () => catalog,
        getDisplaySetByUID: (uid: string) =>
          catalog.find(displaySet => displaySet.displaySetInstanceUID === uid),
        getDisplaySetForSOPInstanceUID: (uid: string) =>
          catalog.find(displaySet => displaySet.SOPInstanceUID === uid),
      },
      cornerstoneViewportService: { getCornerstoneViewport: () => undefined },
      customizationService: { getCustomization: () => undefined },
      uiNotificationService: { show: (notification: Item) => notifications.push(notification) },
    },
  } as unknown as AppTypes.ServicesManager;
  service = new SegmentationService({ servicesManager });
  service.onModeEnter();
  (servicesManager.services as Item).segmentationService = service;
  const dataSource = {
    getConfig: () => ({ bulkDataURI: { enabled: true } }),
    retrieve: { bulkDataURI: jest.fn() },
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
  archived.clear();
  tilt = 0;
  sliceGap = 2;
});

/** The display set of a stored RTSTRUCT, in the catalog. */
function addRow(instance: Item) {
  const displaySet = {
    displaySetInstanceUID: `rt-ds-${instance.SOPInstanceUID}`,
    instance,
    instances: [instance],
    handler: 'rtStructureSet',
  } as unknown as AppTypes.DisplaySet;
  extendRTDisplaySet(displaySet, { servicesManager, extensionManager });
  catalog.push(displaySet);
  return displaySet;
}

/** Opens a stored RTSTRUCT as the viewer does: its display set, then its load. */
async function loadStored(instance: Item) {
  const displaySet = addRow(instance);
  await displaySet.load({});
  return displaySet.displaySetInstanceUID;
}

/** Opens a stored RTSTRUCT, and loads it for editing. */
async function loadForEditing(instance: Item) {
  const id = await loadStored(instance);
  expect(service.unlockSegmentation(id)).toBe(true);
  return id;
}

/** Deletes a loaded structure set, and opens its display set again. */
async function reopen(id: string) {
  expect(service.remove(id)).toBe(true);
  await catalog.find(displaySet => displaySet.displaySetInstanceUID === id).load({});
}

function saveAsRTSTRUCT(segmentationId: string) {
  const { actions } = commandsModule({
    servicesManager,
    extensionManager,
    commandsManager: {},
  } as never);
  return actions.generateContour({ segmentationId, options: {} });
}

function contourUIDs(segmentationId: string, segmentIndex: number): string[] {
  return [
    ...(cstSegmentation.utilities
      .getAnnotationsUIDMapFromSegmentation(segmentationId)
      ?.get(segmentIndex) ?? []),
  ];
}

/** A contour that a user draws on a source image, as the contour tools record it. */
function drawContour(
  segmentationId: string,
  segmentIndex: number,
  polyline: number[][],
  referencedImageId: string
) {
  const { collectionId } = service.getSegmentation(segmentationId);
  const [uid] = annotation.state.addAnnotations(
    [
      {
        annotationUID: `drawn-${segmentIndex}-${polyline[0].join('-')}`,
        highlighted: false,
        invalidated: false,
        isLocked: false,
        isVisible: true,
        data: {
          contour: { closed: true, polyline },
          segmentation: { segmentationId, segmentIndex },
          handles: {},
        },
        metadata: {
          toolName: 'PlanarFreehandContourSegmentationTool',
          referencedImageId,
          FrameOfReferenceUID: FOR,
          viewPlaneNormal: [0, 0, 1],
        },
      } as never,
    ],
    { collectionId }
  );
  expect(uid).toBeDefined();
  return uid;
}

describe('RTSTRUCT round trip', () => {
  it('loads every ROI with its number, contours, references and the contours it cannot show', async () => {
    const id = await loadStored(throughPart10(storedStructureSet()));

    const loaded = service.getSegmentation(id);
    // ROI 0 is not a segment index: it is held as the next index past the ROI numbers.
    expect(Object.keys(loaded.segments).map(Number)).toEqual([3, 7, 12, 20, 21, 30, 40, 41]);
    expect(loaded.segments[41].label).toBe('Body');
    expect(loaded.segments[41].color).toEqual([0, 255, 0]);
    expect(loaded.segments[30].label).toBe('ROI 30');
    expect(loaded.segments[12].label).toBe('PTV');
    expect(contourUIDs(id, 12)).toHaveLength(0);
    // The POINT and the OPEN_NONPLANAR path are kept aside, not given to Cornerstone.
    expect(contourUIDs(id, 3)).toHaveLength(0);
    expect(contourUIDs(id, 20)).toHaveLength(0);
    const [line] = contourUIDs(id, 21).map(uid => annotation.state.getAnnotation(uid));
    expect(line.data.contour.closed).toBe(false);

    // Each contour names the image of its ContourImageSequence.
    const gtv = contourUIDs(id, 7).map(uid => annotation.state.getAnnotation(uid));
    expect(gtv.map(contour => contour.metadata.referencedImageId).sort()).toEqual(['ct:1', 'ct:2']);
    // Also a contour that lies nearer another image than the one it names.
    const [offset] = contourUIDs(id, 40).map(uid => annotation.state.getAnnotation(uid));
    expect(offset.metadata.referencedImageId).toBe('ct:2');
    expect(loaded.representationData.Contour.referencedImageIds).toEqual(sourceIds);

    expect(notifications).toEqual([
      expect.objectContaining({
        type: 'warning',
        message: expect.stringContaining('"Isocenter" (1 POINT); "Catheter" (1 OPEN_NONPLANAR)'),
      }),
    ]);
  });

  it('saves a loaded RTSTRUCT as it was stored', async () => {
    const stored = throughPart10(storedStructureSet());
    const id = await loadStored(stored);

    const { dataset, warnings } = await saveAsRTSTRUCT(id);
    const saved = throughPart10(dataset);

    expect(warnings).toEqual([]);
    expect(saved.ApprovalStatus).toBeUndefined();
    expect(saved.SOPInstanceUID).not.toBe(RT_SOP);
    expect(asArray(saved.StructureSetROISequence).map(item => numberOf(item.ROINumber))).toEqual([
      7, 0, 12, 3, 20, 21, 30, 40,
    ]);
    const before = roisOf(stored);
    const after = roisOf(saved);
    for (const [number, roi] of before) {
      const written = after.get(number);
      expect(written.structureSetROI).toEqual(roi.structureSetROI);
      expect(written.observations).toEqual(roi.observations);
      expect(contoursOf(written)).toEqual(contoursOf(roi));
      const { ContourSequence: _a, ...writtenAttributes } = written.roiContour;
      const { ContourSequence: _b, ...storedAttributes } = roi.roiContour;
      expect({ ...writtenAttributes, ROIDisplayColor: undefined }).toEqual({
        ...storedAttributes,
        ROIDisplayColor: undefined,
      });
    }
    expect(asArray(after.get(0).roiContour.ROIDisplayColor).map(Number)).toEqual([0, 255, 0]);
    expect(saved.ReferencedFrameOfReferenceSequence).toEqual(
      stored.ReferencedFrameOfReferenceSequence
    );
    // The images the contours name, and not ct:3 where Cornerstone placed the
    // unreferenced line.
    expect(
      asArray(saved.ReferencedSeriesSequence).map(series => [
        series.SeriesInstanceUID,
        asArray(series.ReferencedInstanceSequence).map(item => item.ReferencedSOPInstanceUID),
      ])
    ).toEqual([[CT_SERIES, [sopOf(1), sopOf(2)]]]);
  });

  it('saves an edited structure set: unchanged contours and ROIs as stored, edited and new ones as drawn', async () => {
    const stored = throughPart10(storedStructureSet());
    const id = await loadForEditing(stored);

    // Edit the first GTV contour on its image: one corner moves within the slice.
    const edited = contourUIDs(id, 7)
      .map(uid => annotation.state.getAnnotation(uid))
      .find(contour => contour.metadata.referencedImageId === 'ct:1');
    edited.data.contour.polyline[2] = [3, 3, zOf(1)];
    annotation.state.triggerAnnotationModified(edited);
    // Draw on Body, on an image that it has no contour on.
    drawContour(
      id,
      41,
      [
        [1, 1, zOf(2)],
        [4, 1, zOf(2)],
        [4, 4, zOf(2)],
      ],
      'ct:2'
    );
    // A contour that names an image it does not lie on (z = 6, image at z = 0).
    drawContour(
      id,
      21,
      [
        [5, 5, zOf(3)],
        [6, 5, zOf(3)],
        [6, 6, zOf(3)],
      ],
      'ct:0'
    );
    // A new structure with a contour.
    const added = service.addSegment(id, { label: 'New lesion' }) as number;
    drawContour(
      id,
      added,
      [
        [1, 1, zOf(3)],
        [2, 1, zOf(3)],
        [2, 2, zOf(3)],
      ],
      'ct:3'
    );
    // Rename PTV; delete the isocenter, and put an empty new structure at its index.
    service.setSegmentLabel(id, 12, 'PTV 60');
    service.removeSegment(id, 3);
    service.addSegment(id, { segmentIndex: 3, label: 'Marker' });

    const { dataset, warnings } = await saveAsRTSTRUCT(id);
    const saved = throughPart10(dataset);
    const rois = roisOf(saved);
    const before = roisOf(stored);

    expect(warnings).toEqual([
      '1 edited or new contour is saved without an image reference, because it does not lie on the image it is shown on.',
    ]);
    // Loaded ROIs keep their numbers and order. A new structure takes its
    // segment index as its number unless an ROI of the stored set had it.
    expect([...rois.keys()]).toEqual([7, 0, 12, 20, 21, 30, 40, 42, 43]);
    expect(rois.get(43).structureSetROI).toMatchObject({ ROIName: 'Marker' });
    expect(rois.get(43).roiContour.ContourSequence).toBeUndefined();
    expect(rois.get(43).observations).toHaveLength(1);

    // GTV: the unchanged contour as stored, but for its attachment to the edited
    // one, which is a contour of its own now; the edited one with its image.
    const gtv = rois.get(7);
    expect(contoursOf(gtv)).toEqual([
      { type: 'CLOSED_PLANAR', points: 4, data: square(zOf(2)), images: [sopOf(2)], number: 2 },
      {
        type: 'CLOSED_PLANAR',
        points: 4,
        data: [0, 0, 2, 2, 0, 2, 3, 3, 2, 0, 2, 2],
        images: [sopOf(1)],
        number: 3,
      },
    ]);
    // Its geometry changed: no stale volume, and an edited AUTOMATIC ROI is SEMIAUTOMATIC.
    expect(gtv.structureSetROI).toEqual({
      ...before.get(7).structureSetROI,
      ROIGenerationAlgorithm: 'SEMIAUTOMATIC',
      ROIVolume: undefined,
    });
    expect(gtv.structureSetROI.ROIVolume).toBeUndefined();
    expect(gtv.observations).toEqual(before.get(7).observations);

    // Body: the stored contour without an image reference, the drawn one with its image.
    expect(contoursOf(rois.get(0))).toEqual([
      contoursOf(before.get(0))[0],
      { type: 'CLOSED_PLANAR', points: 3, data: [1, 1, 4, 4, 1, 4, 4, 4, 4], images: [sopOf(2)] },
    ]);
    expect(rois.get(0).observations).toEqual(before.get(0).observations);

    // PTV: renamed, everything else as stored, still without contours.
    expect(rois.get(12).structureSetROI).toEqual({
      ...before.get(12).structureSetROI,
      ROIName: 'PTV 60',
    });
    expect(rois.get(12).roiContour.ContourSequence).toBeUndefined();
    expect(rois.get(12).observations).toEqual(before.get(12).observations);

    // The catheter path is written back unchanged, and stays open and nonplanar.
    expect(contoursOf(rois.get(20))).toEqual(contoursOf(before.get(20)));
    // The line keeps its contour; the one that is not on its image names none.
    expect(contoursOf(rois.get(21))).toEqual([
      contoursOf(before.get(21))[0],
      { type: 'CLOSED_PLANAR', points: 3, data: [5, 5, 6, 6, 5, 6, 6, 6, 6], images: [] },
    ]);
    // Its relation to the deleted isocenter is gone.
    const { RTRelatedROISequence: related, ...lineObservation } = before.get(21).observations[0];
    expect(related).toBeDefined();
    expect(rois.get(21).observations).toEqual([lineObservation]);
    // The contour on an image the viewer does not hold keeps its reference.
    expect(contoursOf(rois.get(30))).toEqual(contoursOf(before.get(30)));

    // The new ROI: a new observation number, manual generation.
    const fresh = rois.get(42);
    expect(fresh.structureSetROI).toMatchObject({
      ROIName: 'New lesion',
      ROIGenerationAlgorithm: 'MANUAL',
      ReferencedFrameOfReferenceUID: FOR,
    });
    expect(fresh.observations).toHaveLength(1);
    expect(numberOf(fresh.observations[0].ObservationNumber)).toBe(12);
    expect(contoursOf(fresh)).toEqual([
      { type: 'CLOSED_PLANAR', points: 3, data: [1, 1, 6, 2, 1, 6, 2, 2, 6], images: [sopOf(3)] },
    ]);

    // The structure set names the stored images and the image of the new contour on ct:3.
    expect(referencedImages(saved)).toEqual({
      [CT_SERIES]: [sopOf(0), sopOf(1), sopOf(2), sopOf(3)].sort(),
    });
    // Observation numbers are unique and relations name written observations only.
    const observationNumbers = asArray(saved.RTROIObservationsSequence).map(item =>
      numberOf(item.ObservationNumber)
    );
    expect(new Set(observationNumbers).size).toBe(observationNumbers.length);
    expect(textOf(rois.get(7).observations[0].ROIInterpreter)).toBe('Doe^Jane');

    // Deleted and opened again, it is the stored structure set.
    await reopen(id);
    const original = roisOf(throughPart10((await saveAsRTSTRUCT(id)).dataset));
    expect([...original.keys()]).toEqual([...before.keys()]);
    expect(contoursOf(original.get(7))).toEqual(contoursOf(before.get(7)));
    expect(original.get(12).structureSetROI).toEqual(before.get(12).structureSetROI);
  });

  it('keeps an ROI through an edit with the contour tools, which empties its statistics', async () => {
    const stored = throughPart10(storedStructureSet());
    const before = roisOf(stored);
    const id = await loadForEditing(stored);

    // Cornerstone's contour edits (drawing, smoothing, logical operations)
    // empty the edited segment's cachedStats.
    expect(cstSegmentation.utilities.smoothContours(id, 7, { knotsRatioPercentage: 50 })).toBe(
      true
    );
    expect(service.getSegmentation(id).segments[7].cachedStats).toEqual({});

    const { dataset, warnings } = await saveAsRTSTRUCT(id);
    const rois = roisOf(throughPart10(dataset));
    expect(warnings).toEqual([]);
    expect([...rois.keys()]).toEqual([7, 0, 12, 3, 20, 21, 30, 40]);
    const gtv = rois.get(7);
    expect(gtv.structureSetROI).toEqual({
      ...before.get(7).structureSetROI,
      ROIGenerationAlgorithm: 'SEMIAUTOMATIC',
      ROIVolume: undefined,
    });
    expect(gtv.observations).toEqual(before.get(7).observations);
    // Both contours are new geometry, each on the image it lies on.
    const smoothed = contoursOf(gtv);
    expect(smoothed.map(contour => contour.images).sort()).toEqual([[sopOf(1)], [sopOf(2)]]);
    expect(smoothed.map(contour => contour.data)).not.toContainEqual(square(zOf(1)));
    // The other ROIs are as stored.
    for (const number of [0, 12, 3, 20, 21, 30, 40]) {
      expect(rois.get(number).structureSetROI).toEqual(before.get(number).structureSetROI);
      expect(rois.get(number).observations).toEqual(before.get(number).observations);
      expect(contoursOf(rois.get(number))).toEqual(contoursOf(before.get(number)));
    }
  });

  it('loads a saved revision back with the same ROIs, and saves it again unchanged', async () => {
    const id = await loadForEditing(throughPart10(storedStructureSet()));
    drawContour(
      id,
      41,
      [
        [1, 1, zOf(2)],
        [4, 1, zOf(2)],
        [4, 4, zOf(2)],
      ],
      'ct:2'
    );
    const firstSave = throughPart10((await saveAsRTSTRUCT(id)).dataset);

    const reloadedId = await loadStored(firstSave);
    const reloaded = service.getSegmentation(reloadedId);
    expect(
      Object.values(reloaded.segments)
        .map(segment => segment.label)
        .sort()
    ).toEqual(['Body', 'Catheter', 'GTV', 'Isocenter', 'Line', 'Offset', 'PTV', 'ROI 30'].sort());
    const secondSave = throughPart10((await saveAsRTSTRUCT(reloadedId)).dataset);

    const first = roisOf(firstSave);
    const second = roisOf(secondSave);
    expect([...second.keys()]).toEqual([...first.keys()]);
    for (const [number, roi] of first) {
      expect(second.get(number).structureSetROI).toEqual(roi.structureSetROI);
      expect(second.get(number).observations).toEqual(roi.observations);
      expect(contoursOf(second.get(number))).toEqual(contoursOf(roi));
    }
    expect(secondSave.ReferencedFrameOfReferenceSequence).toEqual(
      firstSave.ReferencedFrameOfReferenceSequence
    );
  });

  it('saves a structure set left without a contour on an image: empty ROIs and contours it cannot show', async () => {
    const stored = throughPart10(storedStructureSet());
    const before = roisOf(stored);
    const id = await loadForEditing(stored);
    for (const segmentIndex of [7, 21, 30, 40, 41]) {
      expect(service.removeSegment(id, segmentIndex)).toBe(true);
    }

    const saved = throughPart10((await saveAsRTSTRUCT(id)).dataset);
    const rois = roisOf(saved);

    // The study of the structure set comes from the source series.
    expect(saved).toMatchObject({ StudyInstanceUID: STUDY, PatientID: 'P1' });
    expect([...rois.keys()]).toEqual([12, 3, 20]);
    for (const number of [12, 3, 20]) {
      expect(rois.get(number).structureSetROI).toEqual(before.get(number).structureSetROI);
      expect(contoursOf(rois.get(number))).toEqual(contoursOf(before.get(number)));
    }
  });

  it('keeps an unchanged CLOSEDPLANAR_XOR ROI, which Cornerstone writes from other vertices', async () => {
    const stored = storedStructureSet();
    stored.StructureSetROISequence.push({
      ROINumber: 50,
      ReferencedFrameOfReferenceUID: FOR,
      ROIName: 'Ring',
      ROIGenerationAlgorithm: 'AUTOMATIC',
      ROIVolume: 64,
    });
    const ring = (from: number, to: number) => [from, from, 2, to, from, 2, to, to, 2, from, to, 2];
    const xor = (ContourNumber: number, ContourData: number[]) => ({
      ContourNumber,
      ContourImageSequence: [imageOf(1)],
      ContourGeometricType: 'CLOSEDPLANAR_XOR',
      NumberOfContourPoints: 4,
      ContourData,
    });
    stored.ROIContourSequence.push({
      ReferencedROINumber: 50,
      ROIDisplayColor: [1, 2, 3],
      ContourSequence: [xor(1, ring(0, 6)), xor(2, ring(2, 4))],
    });
    stored.RTROIObservationsSequence.push({
      ObservationNumber: 50,
      ReferencedROINumber: 50,
      RTROIInterpretedType: 'ORGAN',
      ROIInterpreter: '',
    });
    const read = throughPart10(stored);
    const before = roisOf(read).get(50);
    const id = await loadStored(read);

    for (const state of ['opened', 'loaded']) {
      if (state === 'loaded') {
        service.unlockSegmentation(id);
      }
      const ringROI = roisOf(throughPart10((await saveAsRTSTRUCT(id)).dataset)).get(50);
      // Not taken for an edit: the generation algorithm and the volume stay.
      expect(ringROI.structureSetROI).toEqual(before.structureSetROI);
      const pointsOfRing = (data: number[]) =>
        [0, 3, 6, 9].map(i => data.slice(i, i + 3).join(',')).sort();
      expect(
        contoursOf(ringROI).map(({ data, ...contour }) => ({
          ...contour,
          data: pointsOfRing(data),
        }))
      ).toEqual(
        contoursOf(before).map(({ data, ...contour }) => ({ ...contour, data: pointsOfRing(data) }))
      );
    }
  });

  it('saves a duplicated ROI as a new ROI made from the stored one', async () => {
    const stored = throughPart10(storedStructureSet());
    const before = roisOf(stored);
    const id = await loadForEditing(stored);

    // As the panel's Duplicate does.
    const duplicate = cstUtilities.contourSegmentation.copy(
      { segmentationId: id, segmentIndex: 7 },
      { segmentationId: id, label: 'GTV again', color: [9, 9, 9, 255] }
    ) as number;
    expect(duplicate).toBe(42);

    const rois = roisOf(throughPart10((await saveAsRTSTRUCT(id)).dataset));
    // The stored GTV is as it was; the duplicate is a new ROI after the stored ones.
    expect([...rois.keys()]).toEqual([7, 0, 12, 3, 20, 21, 30, 40, 42]);
    expect(rois.get(7).structureSetROI).toEqual(before.get(7).structureSetROI);
    expect(rois.get(7).observations).toEqual(before.get(7).observations);
    const again = rois.get(42);
    expect(again.structureSetROI).toEqual({
      ...before.get(7).structureSetROI,
      ROINumber: 42,
      ROIName: 'GTV again',
    });
    // Its observations as the GTV's, under new numbers, and relating it to the
    // same observation of the body.
    expect(again.observations).toEqual(
      before.get(7).observations.map((observation, index) => ({
        ...observation,
        ObservationNumber: 12 + index,
        ReferencedROINumber: 42,
      }))
    );
    // The same contours on the same images.
    expect(contoursOf(again)).toEqual(contoursOf(before.get(7)));
    expect(asArray(again.roiContour.ROIDisplayColor).map(Number)).toEqual([9, 9, 9]);
  });

  it('stores each revision as a new instance that names the one before, and keeps what its ROIs said', async () => {
    const { createReportDialogPrompt } = jest.requireMock('@ohif/extension-default');
    createReportDialogPrompt.mockImplementation(async ({ predecessorImageId }) => ({
      value: 'Plan',
      dataSourceName: 'dicomweb',
      series: predecessorImageId,
      action: 1,
    }));
    const stored = throughPart10(storedStructureSet());
    const register = (dataset: Item) => {
      const imageId = `rt:${dataset.SOPInstanceUID}`;
      archived.set(imageId, dataset);
      Object.defineProperty(dataset, 'imageId', { value: imageId, configurable: true });
    };
    const archive = async (dataset: Item) => {
      register(dataset);
      addRow(dataset).dataSourceName = 'dicomweb';
      return { kind: 'stored', instance: dataset };
    };
    register(stored);
    const id = await loadForEditing(stored);
    const { actions } = commandsModule({
      servicesManager,
      extensionManager,
      commandsManager: { runCommand: () => archive },
    } as never);
    const revise = async (segmentIndex: number) => {
      const [uid] = contourUIDs(id, segmentIndex);
      expect(annotation.state.removeAnnotation(uid)).toBe(true);
      expect(service.getSaveState(id).dirty).toBe(true);
      const result = await actions.storeSegmentation({
        segmentationId: id,
        modality: 'RTSTRUCT',
      });
      expect(service.getSaveState(id).dirty).toBe(false);
      return (result as unknown as { instance: Item }).instance;
    };

    const first = await revise(7);
    const second = await revise(30);

    const predecessorOf = (dataset: Item) => {
      const [document] = asArray(dataset.PredecessorDocumentsSequence);
      const [series] = asArray(document?.ReferencedSeriesSequence);
      return asArray(series?.ReferencedSOPSequence)[0]?.ReferencedSOPInstanceUID;
    };
    expect(predecessorOf(first)).toBe(RT_SOP);
    expect(predecessorOf(second)).toBe(first.SOPInstanceUID);
    expect(second.SOPInstanceUID).not.toBe(first.SOPInstanceUID);
    expect(service.getSaveState(id).saved.SOPInstanceUID).toBe(second.SOPInstanceUID);
    // The rows of both revisions open the loaded structure set, until it is deleted.
    const revisions = catalog.slice(-2) as unknown as { resolveOpen: () => string }[];
    expect(revisions.map(row => row.resolveOpen())).toEqual([id, id]);
    expect({ ...revisions[1], dataSourceName: 'archive-2' }.resolveOpen()).toBeUndefined();
    expect(service.remove(id)).toBe(true);
    expect(revisions.map(row => row.resolveOpen())).toEqual([undefined, undefined]);
    // Both edits are in the last revision, next to all that the stored set said.
    const before = roisOf(stored);
    const rois = roisOf(throughPart10(second));
    expect([...rois.keys()]).toEqual([...before.keys()]);
    expect(contoursOf(rois.get(7))).toHaveLength(1);
    expect(contoursOf(rois.get(30))).toHaveLength(0);
    for (const number of [0, 12, 3, 20, 21, 40]) {
      expect(rois.get(number).structureSetROI).toEqual(before.get(number).structureSetROI);
      expect(rois.get(number).observations).toEqual(before.get(number).observations);
      expect(contoursOf(rois.get(number))).toEqual(contoursOf(before.get(number)));
    }
  });

  it('refuses a structure set that numbers two ROIs alike, rather than drop one', async () => {
    const stored = storedStructureSet();
    stored.StructureSetROISequence[1].ROINumber = 7;
    await expect(loadStored(throughPart10(stored))).rejects.toThrow('two ROIs numbered 7');
  });
});

/**
 * Cornerstone does not hold every contour as the file has it. It puts a
 * rounded contour on its slice, joins the rings of an XOR ROI into regions in
 * an order of its own, and writes four decimals. None of that is an edit.
 */
describe('contours that Cornerstone changes on its own', () => {
  const CORNERS = [
    [0, 0],
    [6, 0],
    [6, 6],
    [0, 6],
  ];
  const box = (from: number, to: number) => [
    [from, from],
    [to, from],
    [to, to],
    [from, to],
  ];
  const shifted = (points: number[][], by = 0.1234567) =>
    points.map(point => point.map(value => value + by));
  /** `steps` points on each edge. */
  const dense = (points: number[][], steps: number) =>
    points.flatMap(([x, y], i) => {
      const [toX, toY] = points[(i + 1) % points.length];
      return Array.from({ length: steps }, (_, k) => [
        x + ((toX - x) * k) / steps,
        y + ((toY - y) * k) / steps,
      ]);
    });
  type Stored = { slice: number; points: number[][]; depth?: number; decimals?: number } & Item;
  const contourItem = (
    { slice, points, depth = 0, decimals = 7, ...attributes }: Stored,
    position: number
  ) => ({
    ContourNumber: position + 1,
    ContourImageSequence: [imageOf(slice)],
    ContourGeometricType: 'CLOSED_PLANAR',
    NumberOfContourPoints: points.length,
    ContourData: points.flatMap(point =>
      onSlice(slice, point, depth).map(value => Number(value.toFixed(decimals)))
    ),
    ...attributes,
  });
  /** The stored structure set with other contours in ROI 7, which is AUTOMATIC and has a volume. */
  function structureSetWith(contours: Stored[]) {
    const stored = storedStructureSet();
    stored.ROIContourSequence.find(item => item.ReferencedROINumber === 7).ContourSequence =
      contours.map(contourItem);
    return throughPart10(stored);
  }
  const save = async (id: string) => {
    const { dataset, warnings } = await saveAsRTSTRUCT(id);
    return { saved: throughPart10(dataset), warnings };
  };
  /** What a contour is, without its coordinates. */
  const kindOf = ({ type, images, number, attached }: ReturnType<typeof contourOf>) => ({
    type,
    images,
    number,
    attached,
  });
  /** The largest distance of a written point from the outline that was stored. */
  function distanceFrom(stored: number[], written: number[]) {
    const pointsOf = (data: number[]) =>
      Array.from({ length: data.length / 3 }, (_, i) => data.slice(3 * i, 3 * i + 3));
    const outline = pointsOf(stored);
    return Math.max(
      ...pointsOf(written).map(point =>
        Math.min(...outline.map(other => Math.hypot(...point.map((v, i) => v - other[i]))))
      )
    );
  }
  /** Both saves of a file and of its first save say the same of every ROI. */
  async function expectStableReload(saved: Item) {
    const again = await save(await loadStored(saved));
    const [first, second] = [roisOf(saved), roisOf(again.saved)];
    expect([...second.keys()]).toEqual([...first.keys()]);
    for (const [number, roi] of first) {
      expect(second.get(number).structureSetROI).toEqual(roi.structureSetROI);
      expect(contoursOf(second.get(number)).map(kindOf)).toEqual(contoursOf(roi).map(kindOf));
    }
  }

  it.each([
    ['seven decimals', 0, { points: shifted(CORNERS) }, 1e-4],
    ['a position 0.004 mm beside the slice', 0, { points: CORNERS, depth: 0.004 }, 0.0041],
    ['more digits than one DS value holds', 0, { points: shifted(dense(CORNERS, 2000)) }, 1e-4],
    [
      'tenths of a millimetre on a tilted series',
      25,
      { points: shifted(CORNERS), decimals: 1 },
      0.1,
    ],
  ])('keeps an ROI that nobody edited: %s', async (_, degrees, shape, moved) => {
    tilt = degrees;
    const stored = structureSetWith([
      { slice: 1, ...shape },
      { slice: 2, ...shape, AttachedContours: [1] },
    ]);
    const before = roisOf(stored).get(7);
    const id = await loadStored(stored);
    for (const state of ['opened', 'loaded']) {
      if (state === 'loaded') {
        service.unlockSegmentation(id);
      }
      const { saved, warnings } = await save(id);
      const after = roisOf(saved).get(7);
      expect(warnings).toEqual([]);
      expect(after.structureSetROI).toEqual(before.structureSetROI);
      expect(contoursOf(after).map(kindOf)).toEqual(contoursOf(before).map(kindOf));
      contoursOf(after).forEach((contour, i) =>
        expect(distanceFrom(contoursOf(before)[i].data, contour.data)).toBeLessThan(moved)
      );
    }
    await expectStableReload((await save(id)).saved);

    // An edit of the first contour: the second one stays as stored.
    const edited = contourUIDs(id, 7)
      .map(uid => annotation.state.getAnnotation(uid))
      .find(contour => contour.metadata.referencedImageId === 'ct:1');
    edited.data.contour.polyline[0] = onSlice(1, [-1, -1]) as [number, number, number];
    annotation.state.triggerAnnotationModified(edited);
    const after = roisOf((await save(id)).saved).get(7);
    expect(after.structureSetROI.ROIVolume).toBeUndefined();
    expect(after.structureSetROI.ROIGenerationAlgorithm).toBe('SEMIAUTOMATIC');
    expect(contoursOf(after).map(({ number, images }) => [number, images])).toEqual([
      [2, [sopOf(2)]],
      [3, [sopOf(1)]],
    ]);
  });

  /** Islands and a hole, none of them where Cornerstone puts it. */
  const xorRings = (): Stored[] =>
    [
      { slice: 1, points: shifted(box(10, 11)) },
      { slice: 1, points: shifted(box(2, 4)), AttachedContours: [3] },
      // Points inside straight edges, and one twice.
      { slice: 1, points: shifted([...dense(CORNERS, 3), [0, 1]]) },
      { slice: 2, points: shifted(box(10, 11)) },
      { slice: 2, points: shifted(box(0, 6)) },
    ].map(ring => ({ ...ring, ContourGeometricType: 'CLOSEDPLANAR_XOR' }));

  it.each([
    // The hole is no annotation of its own.
    ['with a hole', xorRings, 4],
    // As many annotations as rings, in another order.
    ['of islands', () => xorRings().filter(({ AttachedContours }) => !AttachedContours), 4],
  ])('gives each ring of an XOR ROI %s its own attributes', async (_, rings, regions) => {
    const stored = structureSetWith(rings());
    const before = roisOf(stored).get(7);
    const id = await loadStored(stored);

    expect(contourUIDs(id, 7)).toHaveLength(regions);
    const { saved } = await save(id);
    const after = roisOf(saved).get(7);
    expect(after.structureSetROI).toEqual(before.structureSetROI);
    expect(contoursOf(after).map(kindOf)).toEqual(contoursOf(before).map(kindOf));
    contoursOf(after).forEach((contour, i) =>
      expect(distanceFrom(contoursOf(before)[i].data, contour.data)).toBeLessThan(1e-3)
    );
    await expectStableReload(saved);
  });

  /** The attributes that tell the stored contours apart, by the coordinates they came with. */
  function expectOwnNumbers(before: Item, after: Item, within: number) {
    const written = contoursOf(after);
    expect(written.map(kindOf)).toEqual(contoursOf(before).map(kindOf));
    written.forEach((contour, i) =>
      expect(distanceFrom(contoursOf(before)[i].data, contour.data)).toBeLessThan(within)
    );
  }

  it('tells a shell of 0.05 mm from the outline around it', async () => {
    const shell = (slice: number, inset: number) => ({
      slice,
      depth: 0.004,
      points: shifted(box(inset, 6 - inset)),
      ContourGeometricType: 'CLOSEDPLANAR_XOR',
    });
    // The inner one first: Cornerstone holds the outer one first.
    const stored = structureSetWith([shell(1, 0.05), shell(1, 0), shell(2, 0), shell(2, 0.05)]);
    const id = await loadStored(stored);
    const { saved } = await save(id);
    const [before, after] = [roisOf(stored).get(7), roisOf(saved).get(7)];
    expect(after.structureSetROI).toEqual(before.structureSetROI);
    expectOwnNumbers(before, after, 0.01);
    await expectStableReload(saved);
  });

  describe('one shape on slices 0.05 mm apart', () => {
    const shape = { points: shifted(CORNERS), depth: 0.004 };
    beforeEach(() => {
      sliceGap = 0.05;
    });

    it('is told by the image that each contour names', async () => {
      const stored = structureSetWith([
        { slice: 2, ...shape },
        { slice: 1, ...shape },
      ]);
      const { saved } = await save(await loadStored(stored));
      const [before, after] = [roisOf(stored).get(7), roisOf(saved).get(7)];
      expect(after.structureSetROI).toEqual(before.structureSetROI);
      expectOwnNumbers(before, after, 0.01);
    });

    it('is not guessed without an image, and still no edit', async () => {
      const stored = structureSetWith(
        [
          { slice: 2, ...shape },
          { slice: 1, ...shape },
          // Another shape: nothing else can be this one.
          { slice: 3, points: shifted(box(1, 5)) },
        ].map(contour => ({ ...contour, ContourImageSequence: undefined }))
      );
      const { saved } = await save(await loadStored(stored));
      const after = roisOf(saved).get(7);
      expect(after.structureSetROI).toEqual(roisOf(stored).get(7).structureSetROI);
      expect(contoursOf(after).map(({ number }) => number)).toEqual([3, 4, 5]);
    });

    /** A contour with a stored number has the coordinates of that number. */
    async function expectNoStrangeNumbers(stored: Item) {
      const { saved } = await save(await loadStored(stored));
      const [before, after] = [roisOf(stored).get(7), roisOf(saved).get(7)];
      expect(after.structureSetROI).toEqual(before.structureSetROI);
      for (const contour of contoursOf(after)) {
        const own = contoursOf(before).find(({ number }) => number === contour.number);
        if (own) {
          expect(distanceFrom(own.data, contour.data)).toBeLessThan(0.01);
        }
      }
    }

    it('does not take the place of a contour that names a wrong image', () =>
      expectNoStrangeNumbers(
        structureSetWith([
          // It lies on slice 2, so the import corrects the image, and nothing says which it was.
          { slice: 2, ...shape, ContourImageSequence: [imageOf(1)] },
          { slice: 1, ...shape, ContourImageSequence: undefined },
        ])
      ));

    it('does not take the place of a ring that Cornerstone joined with another', () =>
      expectNoStrangeNumbers(
        structureSetWith(
          [
            { slice: 1, ...shape },
            { slice: 1, points: shifted(box(3, 9)), depth: 0.004 },
            // The only one of the shape that is left.
            { slice: 2, ...shape },
          ].map(ring => ({
            ...ring,
            ContourGeometricType: 'CLOSEDPLANAR_XOR',
            ContourImageSequence: undefined,
          }))
        )
      ));
  });

  it('keeps the numbers of repeated contours, which are alike', async () => {
    const twice = { slice: 1, points: shifted(CORNERS), depth: 0.004 };
    const stored = structureSetWith([twice, twice, { ...twice, slice: 2 }]);
    const { saved } = await save(await loadStored(stored));
    expect(roisOf(saved).get(7).structureSetROI).toEqual(roisOf(stored).get(7).structureSetROI);
    expectOwnNumbers(roisOf(stored).get(7), roisOf(saved).get(7), 0.01);
  });

  it('gives no contour the attributes of another one that is written with the same digits', async () => {
    // They differ in the plane, by less than the writer keeps.
    const stored = structureSetWith([
      { slice: 1, points: shifted(CORNERS, 0.12341) },
      { slice: 1, points: shifted(CORNERS, 0.12343) },
      { slice: 2, points: shifted(CORNERS, 0.12341) },
    ]);
    const { saved } = await save(await loadStored(stored));
    const after = roisOf(saved).get(7);
    // Nobody edited the ROI. The third contour has an image of its own.
    expect(after.structureSetROI).toEqual(roisOf(stored).get(7).structureSetROI);
    expect(contoursOf(after).map(({ number, images }) => [number, images])).toEqual([
      [3, [sopOf(2)]],
      [4, [sopOf(1)]],
      [5, [sopOf(1)]],
    ]);
  });

  it('keeps attachments to stored contours only, and never gives a new contour an old number', async () => {
    const id = await loadForEditing(
      structureSetWith([
        { slice: 1, points: CORNERS, AttachedContours: [3] },
        // The file has no contour 4. The new one gets that number.
        { slice: 2, points: CORNERS, AttachedContours: [1, 3, 4] },
        { slice: 3, points: CORNERS },
      ])
    );
    const last = contourUIDs(id, 7).find(
      uid => annotation.state.getAnnotation(uid).metadata.referencedImageId === 'ct:3'
    );
    expect(annotation.state.removeAnnotation(last)).toBe(true);
    drawContour(
      id,
      7,
      box(1, 2).map(point => onSlice(0, point)),
      'ct:0'
    );

    const contours = contoursOf(roisOf((await save(id)).saved).get(7));
    expect(contours.map(({ number, attached, images }) => [number, attached, images])).toEqual([
      [1, undefined, [sopOf(1)]],
      [2, [1], [sopOf(2)]],
      [4, undefined, [sopOf(0)]],
    ]);
  });

  describe('contours without a number of their own', () => {
    const unnumbered = { points: CORNERS, ContourNumber: undefined };
    const marker = { points: [[3, 3]], ContourGeometricType: 'POINT', ContourNumber: undefined };
    /** Removes the contour on an image, draws one on the first image, and saves. */
    async function replaceContour(id: string, imageId: string) {
      const removed = contourUIDs(id, 7).find(
        uid => annotation.state.getAnnotation(uid).metadata.referencedImageId === imageId
      );
      expect(annotation.state.removeAnnotation(removed)).toBe(true);
      drawContour(
        id,
        7,
        box(1, 2).map(point => onSlice(0, point)),
        'ct:0'
      );
      return contoursOf(roisOf((await save(id)).saved).get(7)).map(kindOf);
    }

    it('lose their attachment to the last numbered contour with that contour', async () => {
      const stored = structureSetWith([
        { slice: 1, ...unnumbered, AttachedContours: [5] },
        { slice: 2, points: CORNERS, ContourNumber: 5 },
        // OHIF carries this one.
        { slice: 3, ...marker, AttachedContours: [5] },
      ]);
      const id = await loadForEditing(stored);
      // Nothing is lost while the numbered contour is there.
      expect(contoursOf(roisOf((await save(id)).saved).get(7)).map(kindOf)).toEqual(
        contoursOf(roisOf(stored).get(7)).map(kindOf)
      );

      expect(await replaceContour(id, 'ct:2')).toEqual([
        { type: 'CLOSED_PLANAR', images: [sopOf(1)] },
        { type: 'POINT', images: [sopOf(3)] },
        // Not 5, which the file gave to the removed contour.
        { type: 'CLOSED_PLANAR', images: [sopOf(0)], number: 6 },
      ]);
    });

    it('stay without one, as does a new contour, when the file numbers none', async () => {
      const id = await loadForEditing(
        structureSetWith([
          { slice: 1, ...unnumbered },
          { slice: 2, ...unnumbered },
          { slice: 3, ...marker },
        ])
      );
      expect(await replaceContour(id, 'ct:2')).toEqual([
        { type: 'CLOSED_PLANAR', images: [sopOf(1)] },
        { type: 'POINT', images: [sopOf(3)] },
        { type: 'CLOSED_PLANAR', images: [sopOf(0)] },
      ]);
    });
  });

  it('takes rings that Cornerstone joined for no edit, and writes one type for the ROI', async () => {
    const stored = structureSetWith(
      [
        { slice: 1, points: box(0, 4) },
        { slice: 1, points: box(2, 6) },
        { slice: 2, points: box(0, 4) },
      ].map(ring => ({ ...ring, ContourGeometricType: 'CLOSEDPLANAR_XOR' }))
    );
    const id = await loadStored(stored);
    const { saved } = await save(id);
    const after = roisOf(saved).get(7);
    expect(after.structureSetROI).toEqual(roisOf(stored).get(7).structureSetROI);
    const contours = contoursOf(after);
    expect(new Set(contours.map(({ type }) => type)).size).toBe(1);
    expect(contours.find(({ images }) => images[0] === sopOf(2)).number).toBe(3);
    await expectStableReload(saved);
  });

  it('writes an ROI that got a hole as XOR throughout, so that it opens again', async () => {
    const stored = structureSetWith([
      { slice: 1, points: shifted(CORNERS) },
      { slice: 2, points: shifted(CORNERS) },
    ]);
    const id = await loadForEditing(stored);
    const cutter = service.addSegment(id, { label: 'Cutter' }) as number;
    drawContour(
      id,
      cutter,
      box(2, 4).map(point => onSlice(1, point)),
      'ct:1'
    );
    expect(
      cstUtilities.contourSegmentation.subtract(
        { segmentationId: id, segmentIndex: 7 },
        { segmentationId: id, segmentIndex: cutter },
        { segmentationId: id, segmentIndex: 7 }
      )
    ).toBe(7);

    const { saved } = await save(id);
    const after = roisOf(saved).get(7);
    expect(after.structureSetROI.ROIVolume).toBeUndefined();
    expect(contoursOf(after).map(({ type }) => type)).toEqual(Array(3).fill('CLOSEDPLANAR_XOR'));
    // The contour of the other slice is the stored one.
    expect(contoursOf(after).find(({ number }) => number === 2).images).toEqual([sopOf(2)]);
    await expectStableReload(saved);
  });

  it('takes a hole that became a filled contour for an edit, though no point moved', async () => {
    const ring = { slice: 1, ContourGeometricType: 'CLOSEDPLANAR_XOR' };
    const id = await loadForEditing(
      structureSetWith([
        { ...ring, points: box(0, 6) },
        { ...ring, points: box(2, 4) },
      ])
    );
    expect(contourUIDs(id, 7)).toHaveLength(1);
    cstSegmentation.utilities.convertContourHoles({
      from: { segmentationId: id, segmentIndex: 7 },
    });
    expect(contourUIDs(id, 7)).toHaveLength(2);

    const after = roisOf((await save(id)).saved).get(7);
    expect(after.structureSetROI.ROIVolume).toBeUndefined();
    expect(contoursOf(after).map(({ type }) => type)).toEqual(Array(2).fill('CLOSED_PLANAR'));
  });

  it('writes an XOR ROI without its holes as closed contours throughout', async () => {
    const id = await loadForEditing(structureSetWith(xorRings()));
    expect(cstSegmentation.utilities.removeContourHoles(id, 7)).toBe(true);
    drawContour(
      id,
      7,
      box(0, 3).map(point => onSlice(3, point)),
      'ct:3'
    );

    const { saved } = await save(id);
    const after = roisOf(saved).get(7);
    expect(after.structureSetROI.ROIVolume).toBeUndefined();
    expect(contoursOf(after).map(({ type }) => type)).toEqual(Array(5).fill('CLOSED_PLANAR'));
    expect(contoursOf(after).map(({ number }) => number)).toEqual([1, 3, 4, 5, 6]);
    await expectStableReload(saved);
  });

  /** Store, Download and the RTSS download all refuse, and none of them stores or confirms anything. */
  async function expectRefused(id: string, refusal: RegExp) {
    const { createReportDialogPrompt } = jest.requireMock('@ohif/extension-default');
    const storeFn = jest.fn();
    const { actions } = commandsModule({
      servicesManager,
      extensionManager,
      commandsManager: { runCommand: () => storeFn },
    } as never);
    const stateBefore = service.getSaveState(id);
    for (const dataSourceName of ['dicomweb', 'download']) {
      createReportDialogPrompt.mockResolvedValue({ value: 'Plan', dataSourceName, action: 1 });
      await expect(
        actions.storeSegmentation({ segmentationId: id, modality: 'RTSTRUCT' })
      ).rejects.toThrow(refusal);
    }
    await expect(actions.downloadRTSS({ segmentationId: id })).rejects.toThrow(refusal);
    expect(storeFn).not.toHaveBeenCalled();
    expect(service.getSaveState(id)).toEqual(stateBefore);
    expect(service.getImport(id).SOPInstanceUID).toBe(RT_SOP);
  }

  it('refuses to save a hole beside a marker of the same ROI, and saves again once the hole is gone', async () => {
    const stored = structureSetWith([
      { slice: 1, points: CORNERS },
      { slice: 2, points: [[1.1234567, 1]], ContourGeometricType: 'POINT' },
    ]);
    const id = await loadForEditing(stored);
    const cutter = service.addSegment(id, { label: 'Cutter' }) as number;
    drawContour(
      id,
      cutter,
      box(2, 4).map(point => onSlice(1, point)),
      'ct:1'
    );
    // Without a hole the marker is written back, whatever else changed.
    expect(contoursOf(roisOf((await save(id)).saved).get(7))).toEqual(
      contoursOf(roisOf(stored).get(7))
    );
    cstUtilities.contourSegmentation.subtract(
      { segmentationId: id, segmentIndex: 7 },
      { segmentationId: id, segmentIndex: cutter },
      { segmentationId: id, segmentIndex: 7 }
    );
    const [region] = contourUIDs(id, 7).map(uid => annotation.state.getAnnotation(uid));
    expect(region.data.contour.holes).toHaveLength(1);

    await expectRefused(id, /"GTV" was not saved.*Undo or fill the hole/);
    // The edit is still there, unsaved.
    expect(service.getSaveState(id)).toEqual({ dirty: true });
    expect(annotation.state.getAnnotation(region.annotationUID)).toBe(region);
    expect(region.data.contour.holes).toHaveLength(1);

    // The stored outline again, from another vertex, so the ROI is as it was.
    cstSegmentation.utilities.removeContourHoles(id, 7);
    const [before, after] = [roisOf(stored).get(7), roisOf((await save(id)).saved).get(7)];
    expect(after.structureSetROI).toEqual(before.structureSetROI);
    expectOwnNumbers(before, after, 1e-6);
  });

  it.each([
    ['POINT', [[1, 1]]],
    [
      'OPEN_NONPLANAR',
      [
        [0, 0],
        [1, 2],
        [2, 1],
      ],
    ],
  ])(
    'opens a file with a hole and a %s in one ROI, and says that the file needs a correction',
    async (type, points) => {
      const ring = { slice: 1, ContourGeometricType: 'CLOSEDPLANAR_XOR' };
      const stored = structureSetWith([
        { ...ring, points: box(0, 6) },
        { ...ring, points: box(2, 4) },
        { slice: 2, points, ContourGeometricType: type },
      ]);
      const id = await loadForEditing(stored);
      const provenance = () => JSON.stringify(service.getSegmentation(id).segments[7]);
      const imported = provenance();
      // The reader learns it when the file opens, not at the first save.
      expect(openingWarning()).toMatch(
        /"GTV" has a hole too.*cannot be saved or downloaded.*corrected/
      );
      const refusal =
        /^(?!.*Undo or fill).*file that was opened: its structure "GTV".*edits stay open.*corrected/;
      await expectRefused(id, refusal);

      // An edit of another ROI is refused with it, and stays.
      const outline = box(1, 4).map(point => onSlice(2, point));
      const drawn = drawContour(id, 41, outline, 'ct:2');
      expect(service.getSaveState(id)).toEqual({ dirty: true });
      await expectRefused(id, refusal);
      expect(annotation.state.getAnnotation(drawn).data.contour.polyline).toEqual(outline);
      expect(provenance()).toBe(imported);
    }
  );

  /** The warning that a structure set shows when it opens. */
  const openingWarning = () =>
    notifications.find(({ title }) => title === 'RTSTRUCT contours not shown')?.message;

  describe.each([
    ['POINT', [[1, 1]]],
    [
      'OPEN_NONPLANAR',
      [
        [0, 0],
        [1, 2],
        [2, 1],
      ],
    ],
  ])(
    'a file with CLOSEDPLANAR_XOR rings, none of them a hole, and a %s in one ROI',
    (type, points) => {
      const ring = { ContourGeometricType: 'CLOSEDPLANAR_XOR' };
      const withoutHole = () =>
        structureSetWith([
          { ...ring, slice: 1, points: box(0, 6) },
          { slice: 2, points, ContourGeometricType: type },
          { ...ring, slice: 3, points: box(0, 6) },
        ]);

      it('is saved after an edit of another structure, with types that DICOM allows', async () => {
        const stored = withoutHole();
        const id = await loadForEditing(stored);
        // Nothing to warn about but the contour that is not shown.
        expect(openingWarning()).toContain(`"GTV" (1 ${type})`);
        expect(openingWarning()).not.toContain('hole');

        drawContour(
          id,
          41,
          box(1, 4).map(point => onSlice(2, point)),
          'ct:2'
        );
        const { saved, warnings } = await save(id);
        expect(warnings).toEqual([]);
        const [before, after] = [roisOf(stored), roisOf(saved)];
        expect(contoursOf(after.get(0))).toHaveLength(contoursOf(before.get(0)).length + 1);
        // The structure that nobody touched: as stored, but for the type of its rings.
        expect(after.get(7).structureSetROI).toEqual(before.get(7).structureSetROI);
        expect(contoursOf(after.get(7))).toEqual(
          contoursOf(before.get(7)).map(contour => ({
            ...contour,
            type: contour.type === 'CLOSEDPLANAR_XOR' ? 'CLOSED_PLANAR' : contour.type,
          }))
        );
        await expectStableReload(saved);

        // The commands that the reader calls store it and download it.
        const { createReportDialogPrompt } = jest.requireMock('@ohif/extension-default');
        const storeFn = jest.fn(async () => ({ kind: 'download' }));
        const { actions } = commandsModule({
          servicesManager,
          extensionManager,
          commandsManager: { runCommand: () => storeFn },
        } as never);
        createReportDialogPrompt.mockResolvedValue({
          value: 'Plan',
          dataSourceName: 'dicomweb',
          action: 1,
        });
        await actions.storeSegmentation({ segmentationId: id, modality: 'RTSTRUCT' });
        await actions.downloadRTSS({ segmentationId: id });
        expect(storeFn).toHaveBeenCalledTimes(2);
      });

      it('is refused for a hole that the reader made, and the message does not blame the file', async () => {
        const id = await loadForEditing(withoutHole());
        const cutter = service.addSegment(id, { label: 'Cutter' }) as number;
        drawContour(
          id,
          cutter,
          box(2, 4).map(point => onSlice(1, point)),
          'ct:1'
        );
        cstUtilities.contourSegmentation.subtract(
          { segmentationId: id, segmentIndex: 7 },
          { segmentationId: id, segmentIndex: cutter },
          { segmentationId: id, segmentIndex: 7 }
        );
        await expectRefused(id, /^(?!.*file that was opened).*"GTV" was not saved.*Undo or fill/);
      });
    }
  );

  it('writes the contours that it cannot show with every stored digit', async () => {
    const stored = storedStructureSet();
    const path = [0.1234567, 0, 0, 1.7654321, 0, 2, 1, -123.456789012, 4];
    Object.assign(
      stored.ROIContourSequence.find(item => item.ReferencedROINumber === 20).ContourSequence[0],
      { NumberOfContourPoints: 3, ContourData: path }
    );
    const id = await loadStored(throughPart10(stored));
    const [catheter] = contoursOf(roisOf((await save(id)).saved).get(20));
    expect(catheter.data).toEqual(path);
  });

  it('leaves nothing behind when it cannot follow the imported contours, and loads on the next try', async () => {
    const displaySet = addRow(throughPart10(storedStructureSet()));
    const id = displaySet.displaySetInstanceUID;
    // The addition is announced before the import is complete, so a listener can get in the way.
    const { SEGMENTATION_ADDED } = service.EVENTS;
    const { unsubscribe } = service.subscribe(SEGMENTATION_ADDED, () => {
      const [uid] = contourUIDs(id, 7);
      annotation.state.getAnnotation(uid).data.contour.polyline = null;
    });
    await expect(displaySet.load({})).rejects.toThrow();
    unsubscribe();

    expect(service.getSegmentation(id)).toBeUndefined();
    expect(service.getImport(id)).toBeUndefined();
    expect(collections.get(id)).toBeUndefined();
    expect(cache.getGeometry(`${id}:GTV:segmentIndex-7`)).toBeUndefined();

    await displaySet.load({});
    expect(contourUIDs(id, 7)).toHaveLength(2);
  });
});
