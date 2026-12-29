/**
 * Naturalized TID 1500 reports and the image metadata they reference, for
 * tests that run the real Cornerstone 6 annotation store and SR adapters.
 */
export const FRAME_OF_REFERENCE = 'FOR-1';
export const CT_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.2';

export const imageIdOf = (sop: string, frame = 1) =>
  `wadors:https://host/studies/study-1/series/ct-series/instances/${sop}/frames/${frame}`;

/** imagePlaneModule and friends for the `wadors:` image ids of the fixtures. */
export function imageMetadataProvider(type: string, imageId: string) {
  if (typeof imageId !== 'string' || !imageId.includes('/instances/sop-')) {
    return undefined;
  }
  const sop = imageId.split('/instances/')[1].split('/')[0];
  const index = Number(sop.replace('sop-', ''));
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: 16,
        columns: 16,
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
    case 'imagePixelModule':
      return {
        rows: 16,
        columns: 16,
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 0,
        photometricInterpretation: 'MONOCHROME2',
      };
    case 'generalSeriesModule':
      return { modality: 'CT', seriesInstanceUID: 'ct-series', studyInstanceUID: 'study-1' };
    case 'instance':
      return {
        StudyInstanceUID: 'study-1',
        SeriesInstanceUID: 'ct-series',
        SOPInstanceUID: sop,
        SOPClassUID: CT_SOP_CLASS,
        FrameOfReferenceUID: FRAME_OF_REFERENCE,
      };
    default:
      return undefined;
  }
}

const code = (CodeValue: string, CodingSchemeDesignator: string, CodeMeaning: string) => ({
  CodeValue,
  CodingSchemeDesignator,
  CodeMeaning,
});

const trackingIdentifier = (text: string) => ({
  RelationshipType: 'HAS OBS CONTEXT',
  ValueType: 'TEXT',
  ConceptNameCodeSequence: code('112039', 'DCM', 'Tracking Identifier'),
  TextValue: text,
});

const trackingUID = (uid: string) => ({
  RelationshipType: 'HAS OBS CONTEXT',
  ValueType: 'UIDREF',
  ConceptNameCodeSequence: code('112040', 'DCM', 'Tracking Unique Identifier'),
  UID: uid,
});

const imageReference = (sop: string, frames?: unknown) => ({
  ReferencedSOPSequence: {
    ReferencedSOPClassUID: CT_SOP_CLASS,
    ReferencedSOPInstanceUID: sop,
    ...(frames === undefined ? {} : { ReferencedFrameNumber: frames }),
  },
});

const group = (content: unknown[]) => ({
  RelationshipType: 'CONTAINS',
  ValueType: 'CONTAINER',
  ConceptNameCodeSequence: code('125007', 'DCM', 'Measurement Group'),
  ContinuityOfContent: 'SEPARATE',
  ContentSequence: content,
});

/** A Length as Cornerstone writes it: a NUM inferred from a two point polyline. */
export function lengthGroup({
  tuid,
  sop,
  value = [31.456],
  points = [2, 2, 8, 2] as unknown,
  frames,
}: {
  tuid?: string;
  sop: string;
  value?: unknown[];
  points?: unknown;
  frames?: unknown;
}) {
  return group([
    trackingIdentifier('Cornerstone3DTools@^0.1.0:Length'),
    ...(tuid ? [trackingUID(tuid)] : []),
    {
      RelationshipType: 'CONTAINS',
      ValueType: 'NUM',
      ConceptNameCodeSequence: code('G-D7FE', 'SRT', 'Length'),
      MeasuredValueSequence: {
        MeasurementUnitsCodeSequence: code('mm', 'UCUM', 'millimeter'),
        NumericValue: value,
      },
      ContentSequence: {
        RelationshipType: 'INFERRED FROM',
        ValueType: 'SCOORD',
        GraphicType: 'POLYLINE',
        GraphicData: points,
        ContentSequence: imageReference(sop, frames),
      },
    },
  ]);
}

/** A point that no tool of the viewer reads: a TID 1410 style group. */
export function pointGroup({ tuid, sop }: { tuid?: string; sop: string }) {
  return group([
    trackingIdentifier('Some vendor point'),
    ...(tuid ? [trackingUID(tuid)] : []),
    {
      RelationshipType: 'CONTAINS',
      ValueType: 'SCOORD',
      ConceptNameCodeSequence: code('111030', 'DCM', 'Image Region'),
      GraphicType: 'POINT',
      GraphicData: [4, 4],
      ContentSequence: imageReference(sop),
    },
    {
      RelationshipType: 'CONTAINS',
      ValueType: 'CODE',
      ConceptNameCodeSequence: code('121071', 'DCM', 'Finding'),
      ConceptCodeSequence: code('1234', '99VENDOR', 'Nodule'),
    },
  ]);
}

/** A value without geometry. */
export function volumeGroup({ tuid }: { tuid?: string }) {
  return group([
    trackingIdentifier('Volume only'),
    ...(tuid ? [trackingUID(tuid)] : []),
    {
      RelationshipType: 'CONTAINS',
      ValueType: 'NUM',
      ConceptNameCodeSequence: code('G-D705', 'SRT', 'Volume'),
      MeasuredValueSequence: {
        MeasurementUnitsCodeSequence: code('mm3', 'UCUM', 'cubic millimeter'),
        NumericValue: ['0.0012'],
      },
    },
  ]);
}

/** A 3D point: it names a frame of reference, not an image. */
export function point3DGroup({ tuid }: { tuid?: string }) {
  return group([
    trackingIdentifier('Some vendor 3D point'),
    ...(tuid ? [trackingUID(tuid)] : []),
    {
      RelationshipType: 'CONTAINS',
      ValueType: 'SCOORD3D',
      ConceptNameCodeSequence: code('111030', 'DCM', 'Image Region'),
      GraphicType: 'POINT',
      GraphicData: [1, 2, 3],
      ReferencedFrameOfReferenceUID: FRAME_OF_REFERENCE,
    },
  ]);
}

/** A naturalized Comprehensive SR instance of TID 1500 with these measurement groups. */
export function measurementReport(groups: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    StudyInstanceUID: 'study-1',
    SeriesInstanceUID: 'sr-series',
    SOPInstanceUID: `sr-sop-${Math.random().toString(36).slice(2)}`,
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.88.33',
    SeriesNumber: 4701,
    SeriesDescription: 'Measurements',
    Modality: 'SR',
    imageId: 'dicomweb:sr-predecessor',
    ConceptNameCodeSequence: code('126000', 'DCM', 'Imaging Measurement Report'),
    ContentTemplateSequence: { TemplateIdentifier: '1500', MappingResource: 'DCMR' },
    ContentSequence: [
      {
        RelationshipType: 'HAS CONCEPT MOD',
        ValueType: 'CODE',
        ConceptNameCodeSequence: code('121049', 'DCM', 'Language of Content Item and Descendants'),
      },
      {
        RelationshipType: 'CONTAINS',
        ValueType: 'CONTAINER',
        ConceptNameCodeSequence: code('111028', 'DCM', 'Image Library'),
        ContentSequence: [
          {
            ValueType: 'CONTAINER',
            ConceptNameCodeSequence: code('126200', 'DCM', 'Image Library Group'),
            ContentSequence: [{ ValueType: 'IMAGE', ...imageReference('sop-1') }],
          },
        ],
      },
      {
        RelationshipType: 'CONTAINS',
        ValueType: 'CONTAINER',
        ConceptNameCodeSequence: code('126010', 'DCM', 'Imaging Measurements'),
        ContentSequence: groups,
      },
    ],
    ...overrides,
  };
}

/** An image display set of the catalog, holding the CT images of these SOP instances. */
export function ctDisplaySet(displaySetInstanceUID: string, sops: string[]) {
  return {
    displaySetInstanceUID,
    StudyInstanceUID: 'study-1',
    SeriesInstanceUID: 'ct-series',
    Modality: 'CT',
    FrameOfReferenceUID: FRAME_OF_REFERENCE,
    splitKey: `split-${displaySetInstanceUID}`,
    dataSourceName: 'dicomweb',
    imageIds: sops.map(sop => imageIdOf(sop)),
    instances: sops.map(SOPInstanceUID => ({ SOPInstanceUID })),
  };
}
