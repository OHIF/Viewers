import dcmjs from 'dcmjs';

import type { SourceImage } from '../parametricMap';

// UIDs are digits: a DICOM writer drops anything else.
export const FOR = '1.2.3.4.7';
export const sopOf = (index: number) => `1.2.3.4.5.${index + 1}`;
export const ADC_UNITS = {
  CodeValue: 'mm2/s',
  CodingSchemeDesignator: 'UCUM',
  CodeMeaning: 'square millimeter per second',
};

/** Three 2 x 2 source images at z = 0, 2 and 4. */
export const sources: SourceImage[] = [0, 1, 2].map(index => ({
  imageId: `mr:${index}`,
  sopInstanceUID: sopOf(index),
  position: [0, 0, index * 2],
  orientation: [1, 0, 0, 0, 1, 0],
  rows: 2,
  columns: 2,
  frameOfReferenceUID: FOR,
}));

/**
 * A float map of two frames: the first names its source image, the second
 * only its position. The stored values are ADC in 10^-3 mm2/s.
 */
export function adcDataset(): Record<string, unknown> {
  return {
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.30',
    SOPInstanceUID: '1.2.3.4.9.1',
    SeriesInstanceUID: '1.2.3.4.9',
    StudyInstanceUID: '1.2.3.4.1',
    Modality: 'MR',
    FrameOfReferenceUID: FOR,
    Rows: 2,
    Columns: 2,
    NumberOfFrames: 2,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    BitsAllocated: 32,
    FloatPixelData: [new Float32Array([1500, 1000, 0, 2500, 700, 800, 900, 1000]).buffer],
    SharedFunctionalGroupsSequence: [
      {
        PlaneOrientationSequence: [{ ImageOrientationPatient: [1, 0, 0, 0, 1, 0] }],
        RealWorldValueMappingSequence: [
          {
            RealWorldValueSlope: 0.001,
            RealWorldValueIntercept: 0,
            LUTLabel: 'ADC',
            LUTExplanation: 'Apparent diffusion coefficient',
            MeasurementUnitsCodeSequence: [ADC_UNITS],
            QuantityDefinitionSequence: [
              {
                ValueType: 'CODE',
                ConceptNameCodeSequence: [
                  {
                    CodeValue: '246205007',
                    CodingSchemeDesignator: 'SCT',
                    CodeMeaning: 'Quantity',
                  },
                ],
                ConceptCodeSequence: [
                  {
                    CodeValue: '113041',
                    CodingSchemeDesignator: 'DCM',
                    CodeMeaning: 'Apparent Diffusion Coefficient',
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    PerFrameFunctionalGroupsSequence: [
      {
        DerivationImageSequence: [
          { SourceImageSequence: [{ ReferencedSOPInstanceUID: sopOf(2) }] },
        ],
        PlanePositionSequence: [{ ImagePositionPatient: [0, 0, 4] }],
      },
      { PlanePositionSequence: [{ ImagePositionPatient: [0, 0, 0] }] },
    ],
    ReferencedSeriesSequence: [
      {
        SeriesInstanceUID: '1.2.3.4.5',
        ReferencedInstanceSequence: [
          { ReferencedSOPInstanceUID: sopOf(0) },
          { ReferencedSOPInstanceUID: sopOf(2) },
        ],
      },
    ],
  };
}

/** The dataset as a Part 10 file, as the data source serves it. */
export function toPart10(dataset: Record<string, unknown>): ArrayBuffer {
  const { DicomDict, DicomMetaDictionary } = dcmjs.data;
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: dataset.SOPClassUID,
    MediaStorageSOPInstanceUID: dataset.SOPInstanceUID,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '1.2.3.4.8',
  };
  const dict = new DicomDict(DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = DicomMetaDictionary.denaturalizeDataset(dataset);
  return dict.write();
}
