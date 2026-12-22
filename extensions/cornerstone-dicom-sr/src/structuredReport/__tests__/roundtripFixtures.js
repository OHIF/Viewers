/**
 * A study for round trips of measurement reports through DICOM Part 10: an
 * oblique CT series, a multi-frame series, and the reports that measure them.
 * The UIDs are digits only, which dcmjs needs to write them.
 */
import { utilities as csUtils } from '@cornerstonejs/core';
import dcmjs from 'dcmjs';

const ROOT = '1.2.826.0.1.3680043.8.498.77';
export const STUDY = `${ROOT}.1`;
export const CT_SERIES = `${ROOT}.2`;
export const MF_SERIES = `${ROOT}.3`;
export const SR_SERIES = `${ROOT}.4`;
export const FRAME_OF_REFERENCE = `${ROOT}.5`;
export const CT_CLASS = '1.2.840.10008.5.1.4.1.1.2';
export const MF_CLASS = '1.2.840.10008.5.1.4.1.1.3.1';
export const COMPREHENSIVE_SR = '1.2.840.10008.5.1.4.1.1.88.33';
export const COMPREHENSIVE_3D_SR = '1.2.840.10008.5.1.4.1.1.88.34';

/** A prior CT study of the same patient. */
export const PRIOR_STUDY = `${ROOT}.11`;
export const PRIOR_SERIES = `${ROOT}.12`;
export const PRIOR_FRAME_OF_REFERENCE = `${ROOT}.15`;

export const ctSop = n => `${CT_SERIES}.${n}`;
export const priorSop = n => `${PRIOR_SERIES}.${n}`;
export const MF_SOP = `${MF_SERIES}.1`;
export const MF_FRAMES = 4;

const imageIdOf = (series, sop, frame = 1, study = STUDY) =>
  `wadors:https://host/studies/${study}/series/${series}/instances/${sop}/frames/${frame}`;
export const ctImageId = n => imageIdOf(CT_SERIES, ctSop(n));
export const priorImageId = n => imageIdOf(PRIOR_SERIES, priorSop(n), 1, PRIOR_STUDY);
export const mfImageId = frame => imageIdOf(MF_SERIES, MF_SOP, frame);
export const reportImageId = sop => imageIdOf(SR_SERIES, sop);

/** An oblique plane with a spacing that is not a round number, as a CT series has. */
const ROW_COSINES = [0.8660254037844387, 0.5, 0];
const COLUMN_COSINES = [-0.5, 0.8660254037844387, 0];
const SPACING = 0.703125;

const patient = {
  PatientName: 'Roundtrip^Report',
  PatientID: 'RT-1',
  PatientBirthDate: '19700101',
  PatientSex: 'O',
  StudyDate: '20261221',
  StudyTime: '101500',
  AccessionNumber: 'A-1',
  StudyID: '1',
  ReferringPhysicianName: '',
};

/** The reports that the metadata provider answers for, by image id. */
const reports = new Map();

/** Lets the metadata provider answer for a stored report, as OHIF's does for an instance. */
export function registerReport(imageId, dataset) {
  reports.set(imageId, dataset);
}

function parse(imageId) {
  if (typeof imageId !== 'string' || !imageId.startsWith('wadors:') || !imageId.includes(ROOT)) {
    return undefined;
  }
  const parts = imageId.split('/studies/')[1].split('/');
  return { study: parts[0], series: parts[2], sop: parts[4], frame: Number(parts[6]) || 1 };
}

function reportMetadata(type, report) {
  switch (type) {
    case 'instance':
      return report;
    case 'sopCommonModule':
      return { sopClassUID: report.SOPClassUID, sopInstanceUID: report.SOPInstanceUID };
    case 'generalImageModule':
      return { instanceNumber: report.InstanceNumber };
    case 'generalStudyModule':
      return { studyInstanceUID: report.StudyInstanceUID, studyDate: report.StudyDate };
    case 'generalSeriesModule':
      return {
        seriesInstanceUID: report.SeriesInstanceUID,
        modality: 'SR',
        seriesNumber: report.SeriesNumber,
        seriesDate: report.SeriesDate,
        seriesTime: report.SeriesTime,
        seriesDescription: report.SeriesDescription,
      };
    default:
      return undefined;
  }
}

/** The metadata of the images and the reports of the study. */
export function roundtripMetadataProvider(type, imageId) {
  const report = reports.get(imageId);
  if (report) {
    return reportMetadata(type, report);
  }
  const parsed = parse(imageId);
  if (!parsed || parsed.series === SR_SERIES) {
    return undefined;
  }
  const isMultiframe = parsed.series === MF_SERIES;
  const isPrior = parsed.study === PRIOR_STUDY;
  const index = isMultiframe ? 1 : Number(parsed.sop.split('.').pop());
  const SOPClassUID = isMultiframe ? MF_CLASS : CT_CLASS;
  const frameOfReferenceUID = isPrior ? PRIOR_FRAME_OF_REFERENCE : FRAME_OF_REFERENCE;
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: 32,
        columns: 32,
        rowCosines: ROW_COSINES,
        columnCosines: COLUMN_COSINES,
        imageOrientationPatient: [...ROW_COSINES, ...COLUMN_COSINES],
        imagePositionPatient: [-120.5, -98.25, isMultiframe ? 50 : index * 2.5],
        pixelSpacing: [SPACING, SPACING],
        rowPixelSpacing: SPACING,
        columnPixelSpacing: SPACING,
        sliceThickness: 2.5,
        frameOfReferenceUID,
      };
    case 'imagePixelModule':
      return {
        rows: 32,
        columns: 32,
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 0,
        photometricInterpretation: 'MONOCHROME2',
      };
    case 'generalSeriesModule':
      return {
        modality: isMultiframe ? 'US' : 'CT',
        seriesInstanceUID: parsed.series,
        studyInstanceUID: parsed.study,
        seriesNumber: isMultiframe ? 3 : 2,
      };
    case 'sopCommonModule':
      return { sopClassUID: SOPClassUID, sopInstanceUID: parsed.sop };
    case 'frameNumber':
      return parsed.frame;
    case 'instance':
      return {
        ...patient,
        ...(isPrior ? { StudyDate: '20250615', AccessionNumber: 'A-0', StudyID: '0' } : {}),
        StudyInstanceUID: parsed.study,
        SeriesInstanceUID: parsed.series,
        SOPInstanceUID: parsed.sop,
        SOPClassUID,
        Modality: isMultiframe ? 'US' : 'CT',
        SeriesNumber: isMultiframe ? 3 : 2,
        FrameOfReferenceUID: frameOfReferenceUID,
        ...(isMultiframe ? { NumberOfFrames: MF_FRAMES } : {}),
      };
    default:
      return undefined;
  }
}

/** An image display set of the catalog. */
export function imageDisplaySet(displaySetInstanceUID, imageIds, series = CT_SERIES) {
  const isPrior = series === PRIOR_SERIES;
  return {
    displaySetInstanceUID,
    StudyInstanceUID: isPrior ? PRIOR_STUDY : STUDY,
    SeriesInstanceUID: series,
    Modality: series === MF_SERIES ? 'US' : 'CT',
    FrameOfReferenceUID: isPrior ? PRIOR_FRAME_OF_REFERENCE : FRAME_OF_REFERENCE,
    splitKey: `split-${displaySetInstanceUID}`,
    dataSourceName: 'dicomweb',
    imageIds,
    instances: [],
  };
}

/** The world position of an image point (column, row). */
export function world(imageId, column, row) {
  return csUtils.imageToWorldCoords(imageId, [column, row]);
}

const stats = (imageId, values) => ({
  [`imageId:${imageId}`]: values,
});

const base = (toolName, imageId) => ({
  annotationUID: csUtils.uuidv4(),
  highlighted: false,
  invalidated: false,
  isLocked: false,
  isVisible: true,
  metadata: { toolName, referencedImageId: imageId, FrameOfReferenceUID: FRAME_OF_REFERENCE },
});

/** A Length as the Cornerstone tool leaves it. */
export function lengthAnnotation(imageId, label, extra = {}) {
  const points = [world(imageId, 4.25, 5.5), world(imageId, 19.75, 11.125)];
  return {
    ...base('Length', imageId),
    data: {
      label,
      handles: { points, activeHandleIndex: null, textBox: { hasMoved: false } },
      cachedStats: stats(imageId, { length: 11.795341, unit: 'mm' }),
      ...extra,
    },
  };
}

/** A Bidirectional as the Cornerstone tool leaves it. */
export function bidirectionalAnnotation(imageId, label) {
  return {
    ...base('Bidirectional', imageId),
    data: {
      label,
      handles: {
        points: [
          world(imageId, 6, 16),
          world(imageId, 26, 16),
          world(imageId, 16, 11),
          world(imageId, 16, 21),
        ],
        activeHandleIndex: null,
        textBox: { hasMoved: false },
      },
      cachedStats: stats(imageId, { length: 14.0625, width: 7.03125, unit: 'mm' }),
    },
  };
}

/** An ArrowAnnotate as the Cornerstone tool leaves it, with a coded finding. */
export function arrowAnnotation(imageId, label, finding) {
  return {
    ...base('ArrowAnnotate', imageId),
    data: {
      label,
      text: label,
      finding,
      handles: {
        points: [world(imageId, 8, 8), world(imageId, 14, 12)],
        arrowFirst: true,
        activeHandleIndex: null,
        textBox: { hasMoved: false },
      },
    },
  };
}

/** A CircleROI as the Cornerstone tool leaves it, with its statistics. */
export function circleAnnotation(imageId, label) {
  return {
    ...base('CircleROI', imageId),
    data: {
      label,
      handles: {
        points: [world(imageId, 16, 16), world(imageId, 20, 16)],
        activeHandleIndex: null,
        textBox: { hasMoved: false },
      },
      cachedStats: stats(imageId, {
        area: 24.850488,
        areaUnit: 'mm²',
        radius: 2.8125,
        radiusUnit: 'mm',
        mean: 41.25,
        stdDev: 3.5,
        max: 52,
        min: 30,
        modalityUnit: 'HU',
      }),
    },
  };
}

/** The naturalized dataset that a DICOM Part 10 file of a dataset reads back as. */
export function throughPart10(dataset) {
  const buffer = dcmjs.data.datasetToDict(dataset).write();
  const read = dcmjs.data.DicomMessage.readFile(buffer);
  const natural = dcmjs.data.DicomMetaDictionary.naturalizeDataset(read.dict);
  natural._meta = dcmjs.data.DicomMetaDictionary.namifyDataset(read.meta);
  return natural;
}

/**
 * Content as plain, comparable values: no `_vrMap`, every sequence a list,
 * every value list a list (dcmjs reads a value of multiplicity 1 back as a
 * list or not, by VR).
 */
export function comparable(value, key) {
  if (ArrayBuffer.isView(value)) {
    if ('length' in value && typeof value.length === 'number') {
      return Array.from({ length: value.length }, (_, i) => value[i]);
    }
    return Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }
  if (Array.isArray(value)) {
    const items = value.map(item => comparable(item));
    return items.length === 1 && !isListValued(key) ? items[0] : items;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .filter(name => name !== '_vrMap')
        .sort()
        .map(name => [name, comparable(value[name], name)])
    );
  }
  return value;
}

/** The attributes whose value is a list whatever its length. */
const isListValued = key => key === 'GraphicData';

const code = (CodeValue, CodingSchemeDesignator, CodeMeaning) => ({
  CodeValue,
  CodingSchemeDesignator,
  CodeMeaning,
});

export const codes = {
  margin: code('RID5709', 'RADLEX', 'Margin'),
  spiculated: code('RID5713', 'RADLEX', 'Spiculated margin'),
  nodule: { ...code('27925004', 'SCT', 'Nodular density'), CodingSchemeVersion: '2026-01' },
  lung: code('39607008', 'SCT', 'Lung structure'),
  right: code('24028007', 'SCT', 'Right'),
  laterality: code('272741003', 'SCT', 'Laterality'),
  mass: code('4147007', 'SCT', 'Mass'),
  qualitativeEvaluations: code('C0034375', 'UMLS', 'Qualitative Evaluations'),
  response: code('RID49488', 'RADLEX', 'Overall response'),
  stable: code('RID49495', 'RADLEX', 'Stable disease'),
  region: code('111030', 'DCM', 'Image Region'),
  trackingIdentifier: code('112039', 'DCM', 'Tracking Identifier'),
  trackingUID: code('112040', 'DCM', 'Tracking Unique Identifier'),
  measurementGroup: code('125007', 'DCM', 'Measurement Group'),
  finding: code('121071', 'DCM', 'Finding'),
  findingSite: code('363698007', 'SCT', 'Finding Site'),
  volume: code('118565006', 'SCT', 'Volume'),
};

/** A coded qualitative evaluation, as TID 1501 holds one. */
export const qualitativeEvaluation = (name, value) => ({
  RelationshipType: 'CONTAINS',
  ValueType: 'CODE',
  ConceptNameCodeSequence: name,
  ConceptCodeSequence: value,
});

/** A finding of another vendor that no adapter reads: a point on a list of frames. */
export function vendorPointGroup(uid, frames) {
  return {
    RelationshipType: 'CONTAINS',
    ValueType: 'CONTAINER',
    ConceptNameCodeSequence: codes.measurementGroup,
    ContinuityOfContent: 'SEPARATE',
    ContentSequence: [
      {
        RelationshipType: 'HAS OBS CONTEXT',
        ValueType: 'TEXT',
        ConceptNameCodeSequence: codes.trackingIdentifier,
        TextValue: 'Vendor point 1',
      },
      {
        RelationshipType: 'HAS OBS CONTEXT',
        ValueType: 'UIDREF',
        ConceptNameCodeSequence: codes.trackingUID,
        UID: uid,
      },
      {
        RelationshipType: 'CONTAINS',
        ValueType: 'CODE',
        ConceptNameCodeSequence: codes.finding,
        ConceptCodeSequence: codes.nodule,
      },
      {
        RelationshipType: 'CONTAINS',
        ValueType: 'CODE',
        ConceptNameCodeSequence: codes.findingSite,
        ConceptCodeSequence: codes.lung,
        ContentSequence: [
          {
            RelationshipType: 'HAS CONCEPT MOD',
            ValueType: 'CODE',
            ConceptNameCodeSequence: codes.laterality,
            ConceptCodeSequence: codes.right,
          },
        ],
      },
      {
        RelationshipType: 'CONTAINS',
        ValueType: 'SCOORD',
        ConceptNameCodeSequence: codes.region,
        GraphicType: 'POINT',
        GraphicData: [12.3456789, 7.654321],
        ContentSequence: [
          {
            RelationshipType: 'SELECTED FROM',
            ValueType: 'IMAGE',
            ReferencedSOPSequence: [
              {
                ReferencedSOPClassUID: MF_CLASS,
                ReferencedSOPInstanceUID: MF_SOP,
                ReferencedFrameNumber: frames,
              },
            ],
          },
        ],
      },
      {
        RelationshipType: 'CONTAINS',
        ValueType: 'NUM',
        ConceptNameCodeSequence: codes.volume,
        MeasuredValueSequence: [
          {
            MeasurementUnitsCodeSequence: code('mm3', 'UCUM', 'cubic millimeter'),
            NumericValue: '1234.56789012',
          },
        ],
      },
      qualitativeEvaluation(codes.margin, codes.spiculated),
    ],
  };
}

/** A 3D point of another vendor: a frame of reference, no image. */
export function vendorPoint3DGroup(uid) {
  return {
    RelationshipType: 'CONTAINS',
    ValueType: 'CONTAINER',
    ConceptNameCodeSequence: codes.measurementGroup,
    ContinuityOfContent: 'SEPARATE',
    ContentSequence: [
      {
        RelationshipType: 'HAS OBS CONTEXT',
        ValueType: 'TEXT',
        ConceptNameCodeSequence: codes.trackingIdentifier,
        TextValue: 'Vendor 3D point',
      },
      {
        RelationshipType: 'HAS OBS CONTEXT',
        ValueType: 'UIDREF',
        ConceptNameCodeSequence: codes.trackingUID,
        UID: uid,
      },
      {
        RelationshipType: 'CONTAINS',
        ValueType: 'SCOORD3D',
        ConceptNameCodeSequence: codes.region,
        GraphicType: 'POINT',
        GraphicData: [-101.25, -80.5, 7.5],
        ReferencedFrameOfReferenceUID: FRAME_OF_REFERENCE,
      },
    ],
  };
}

/** A report-level qualitative evaluation container (TID 1500). */
export const reportQualitativeEvaluations = (value = codes.stable) => ({
  RelationshipType: 'CONTAINS',
  ValueType: 'CONTAINER',
  ConceptNameCodeSequence: codes.qualitativeEvaluations,
  ContinuityOfContent: 'SEPARATE',
  ContentSequence: [qualitativeEvaluation(codes.response, value)],
});

const context = (RelationshipType, ValueType, concept, value) => ({
  RelationshipType,
  ValueType,
  ConceptNameCodeSequence: concept,
  ...value,
});

/**
 * The root context of a report of a device, in German, as the AI reports of
 * IDC write it (TID 1500 rows 2 to 4): the language, a device observer with
 * an attribute of the vendor's own after it, the time point of the subject,
 * and two procedures reported.
 */
export function deviceReportContext({ timePoint = 'Baseline', device = 'LesionFinder' } = {}) {
  return [
    context(
      'HAS CONCEPT MOD',
      'CODE',
      code('121049', 'DCM', 'Language of Content Item and Descendants'),
      {
        ConceptCodeSequence: code('de', 'RFC5646', 'German'),
        ContentSequence: [
          context('HAS CONCEPT MOD', 'CODE', code('121046', 'DCM', 'Country of Language'), {
            ConceptCodeSequence: code('DE', 'ISO3166_1', 'Germany'),
          }),
        ],
      }
    ),
    context('HAS OBS CONTEXT', 'CODE', code('121005', 'DCM', 'Observer Type'), {
      ConceptCodeSequence: code('121007', 'DCM', 'Device'),
    }),
    context('HAS OBS CONTEXT', 'UIDREF', code('121012', 'DCM', 'Device Observer UID'), {
      UID: `${ROOT}.60`,
    }),
    context('HAS OBS CONTEXT', 'TEXT', code('121013', 'DCM', 'Device Observer Name'), {
      TextValue: device,
    }),
    context('HAS OBS CONTEXT', 'TEXT', code('V-1', '99VENDOR', 'Device Licence'), {
      TextValue: 'Site 7',
    }),
    context('HAS OBS CONTEXT', 'TEXT', code('C2348792', 'UMLS', 'Time Point'), {
      TextValue: timePoint,
    }),
    context('HAS CONCEPT MOD', 'CODE', code('121058', 'DCM', 'Procedure reported'), {
      ConceptCodeSequence: code('169069000', 'SCT', 'Computed tomography of chest'),
    }),
    context('HAS CONCEPT MOD', 'CODE', code('121058', 'DCM', 'Procedure reported'), {
      ConceptCodeSequence: code('363679005', 'SCT', 'Imaging procedure'),
    }),
  ];
}

/** The algorithm that made every observation of an Imaging Measurements container (TID 4019). */
export const algorithmIdentification = () =>
  context('HAS CONCEPT MOD', 'TEXT', code('111001', 'DCM', 'Algorithm Name'), {
    TextValue: 'LesionFinder',
    ContentSequence: [
      context('HAS CONCEPT MOD', 'TEXT', code('111003', 'DCM', 'Algorithm Version'), {
        TextValue: '2.1',
      }),
    ],
  });

/** A report with its root context replaced by another writer's. */
export function withRootContext(report, rootContext) {
  report.ContentSequence = [
    ...rootContext,
    ...[].concat(report.ContentSequence).filter(item => item.RelationshipType === 'CONTAINS'),
  ];
  return report;
}

/**
 * A point of another vendor that the Probe adapter reads by its graphic (a
 * top-level POINT, TID 1501 row 10c): a value at the point (`atPoint`,
 * measured on its coordinates, which the adapter reads the point from) and a
 * value of the lesion with no coordinates of its own.
 */
export function vendorProbeGroup(uid, imageId, atPoint) {
  const scoord = RelationshipType => ({
    RelationshipType,
    ValueType: 'SCOORD',
    GraphicType: 'POINT',
    GraphicData: [10.5, 12.25],
    ContentSequence: [
      {
        RelationshipType: 'SELECTED FROM',
        ValueType: 'IMAGE',
        ReferencedSOPSequence: [
          {
            ReferencedSOPClassUID: CT_CLASS,
            ReferencedSOPInstanceUID: parse(imageId).sop,
          },
        ],
      },
    ],
  });
  return {
    RelationshipType: 'CONTAINS',
    ValueType: 'CONTAINER',
    ConceptNameCodeSequence: codes.measurementGroup,
    ContinuityOfContent: 'SEPARATE',
    ContentSequence: [
      context('HAS OBS CONTEXT', 'TEXT', codes.trackingIdentifier, { TextValue: 'Vendor probe' }),
      context('HAS OBS CONTEXT', 'UIDREF', codes.trackingUID, { UID: uid }),
      { ...scoord('CONTAINS'), ConceptNameCodeSequence: codes.region },
      {
        RelationshipType: 'CONTAINS',
        ValueType: 'NUM',
        ConceptNameCodeSequence: atPoint,
        MeasuredValueSequence: [
          {
            MeasurementUnitsCodeSequence: code("[hnsf'U]", 'UCUM', 'Hounsfield unit'),
            NumericValue: '41.5',
          },
        ],
        ContentSequence: [scoord('INFERRED FROM')],
      },
      {
        RelationshipType: 'CONTAINS',
        ValueType: 'NUM',
        ConceptNameCodeSequence: codes.volume,
        MeasuredValueSequence: [
          {
            MeasurementUnitsCodeSequence: code('mm3', 'UCUM', 'cubic millimeter'),
            NumericValue: '880.25',
          },
        ],
      },
      qualitativeEvaluation(codes.margin, codes.spiculated),
    ],
  };
}

/** The concept of the value at a point that the Probe adapter writes, and another. */
export const pointValues = {
  probe: code('111010', 'DCM', 'Center'),
  mean: code('373098007', 'SCT', 'Mean'),
};
