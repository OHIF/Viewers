import { metaData } from '@cornerstonejs/core';
import { DicomMetadataStore } from '@ohif/core';

import generateReport from './generateReport';
import { createStoredFinding, indexReport } from '../structuredReport/storedFinding';
import * as fx from '../structuredReport/__tests__/roundtripFixtures';

jest.mock('@cornerstonejs/adapters', () => ({
  ...jest.requireActual('@cornerstonejs/adapters'),
  version: '9.9.9',
}));

metaData.addProvider(fx.roundtripMetadataProvider, 10000);

const imageMeasurementsOf = dataset =>
  dataset.ContentSequence.find(item => item.ConceptNameCodeSequence?.CodeValue === '126010');

/** A finding of a loaded report that no adapter reads, with its stored group. */
function storedDisplay(group: Record<string, unknown>) {
  const display = {
    annotationUID: 'display-1',
    metadata: { toolName: 'DICOMSRDisplay', referencedImageId: fx.ctImageId(2) },
    data: { handles: { points: [] }, label: undefined } as Record<string, any>,
  };
  display.data.storedFinding = createStoredFinding(
    [group],
    display,
    indexReport({
      StudyInstanceUID: fx.STUDY,
      SeriesInstanceUID: fx.SR_SERIES,
      SOPInstanceUID: `${fx.SR_SERIES}.1`,
      SOPClassUID: fx.COMPREHENSIVE_SR,
      ContentSequence: [],
    })
  );
  return display;
}

describe('generateReport', () => {
  const env = { ...process.env };

  beforeEach(() => {
    process.env.VERSION_NUMBER = '3.14.0';
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it('names OHIF and the CS3D adapters as the writer of the SR', () => {
    const dataset = generateReport([fx.lengthAnnotation(fx.ctImageId(1))]);

    expect(dataset).toMatchObject({
      Manufacturer: 'OHIF',
      ManufacturerModelName: '@cornerstonejs/adapters',
      SoftwareVersions: ['OHIF 3.14.0', 'CS3D 9.9.9'],
    });
  });

  it('keeps a writer value that the caller gives', () => {
    const dataset = generateReport([fx.lengthAnnotation(fx.ctImageId(1))], {
      Manufacturer: 'Site viewer',
    });

    expect(dataset.Manufacturer).toBe('Site viewer');
  });

  it('keeps the OHIF value for an empty caller value', () => {
    const dataset = generateReport([fx.lengthAnnotation(fx.ctImageId(1))], {
      Manufacturer: '',
    });

    expect(dataset.Manufacturer).toBe('OHIF');
  });

  it('writes a finding that no adapter reads as the report stored it, with its evidence', () => {
    const group = {
      ValueType: 'CONTAINER',
      ContentSequence: [
        {
          ValueType: 'SCOORD',
          GraphicType: 'POINT',
          GraphicData: new Float32Array([1, 2]),
          ContentSequence: {
            ValueType: 'IMAGE',
            ReferencedSOPSequence: {
              ReferencedSOPClassUID: fx.CT_CLASS,
              ReferencedSOPInstanceUID: fx.ctSop(2),
            },
          },
        },
      ],
    };

    // No adapter writes anything: the patient and study come from the finding's image.
    const dataset = generateReport([storedDisplay(group)]);

    expect(imageMeasurementsOf(dataset).ContentSequence).toEqual([
      {
        ValueType: 'CONTAINER',
        ContentSequence: [
          {
            ValueType: 'SCOORD',
            GraphicType: 'POINT',
            GraphicData: [1, 2],
            ContentSequence: group.ContentSequence[0].ContentSequence,
          },
        ],
      },
    ]);
    expect(dataset).toMatchObject({
      PatientID: 'RT-1',
      StudyInstanceUID: fx.STUDY,
      SOPClassUID: fx.COMPREHENSIVE_SR,
      CurrentRequestedProcedureEvidenceSequence: [
        {
          StudyInstanceUID: fx.STUDY,
          ReferencedSeriesSequence: [
            {
              SeriesInstanceUID: fx.CT_SERIES,
              ReferencedSOPSequence: [
                { ReferencedSOPClassUID: fx.CT_CLASS, ReferencedSOPInstanceUID: fx.ctSop(2) },
              ],
            },
          ],
        },
      ],
      PredecessorDocumentsSequence: [
        {
          StudyInstanceUID: fx.STUDY,
          ReferencedSeriesSequence: [
            {
              SeriesInstanceUID: fx.SR_SERIES,
              ReferencedSOPSequence: [
                {
                  ReferencedSOPClassUID: fx.COMPREHENSIVE_SR,
                  ReferencedSOPInstanceUID: `${fx.SR_SERIES}.1`,
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it('writes a Comprehensive 3D SR for 3D coordinates that a report stored', () => {
    const dataset = generateReport([storedDisplay(fx.vendorPoint3DGroup('1.2.3.4'))]);

    expect(dataset.SOPClassUID).toBe(fx.COMPREHENSIVE_3D_SR);
    // It references no image: it has no image library, which lists at least one.
    expect(
      dataset.ContentSequence.map(item => item.ConceptNameCodeSequence?.CodeValue)
    ).not.toContain('111028');
  });

  it('writes an Enhanced SR for new measurements only', () => {
    const dataset = generateReport([fx.lengthAnnotation(fx.ctImageId(1))]);

    expect(dataset.SOPClassUID).toBe('1.2.840.10008.5.1.4.1.1.88.22');
  });

  it('refuses stored content that refers to other content by its position', () => {
    const group = {
      ValueType: 'CONTAINER',
      ContentSequence: [
        { RelationshipType: 'INFERRED FROM', ReferencedContentItemIdentifier: [1, 5, 1] },
      ],
    };

    expect(() => generateReport([storedDisplay(group)])).toThrow(
      'display-1 (DICOMSRDisplay): the report refers to its content by position'
    );
  });

  it('refuses to write a report of no measurement', () => {
    expect(() => generateReport([])).toThrow('There are no measurements to write');
  });

  it('refuses two measurements for one finding of a report', () => {
    const group = fx.vendorPoint3DGroup('1.2.3.4');
    const duplicate = { ...storedDisplay(group), annotationUID: 'display-2' };

    expect(() => generateReport([storedDisplay(group), duplicate])).toThrow(
      'display-1 (DICOMSRDisplay) and display-2 (DICOMSRDisplay) (tracking UID 1.2.3.4)'
    );
    // A finding without a tracking UID is the groups it stored.
    const untracked = {
      ...group,
      ContentSequence: group.ContentSequence.filter(
        item => item.ConceptNameCodeSequence.CodeValue !== '112040'
      ),
    };
    expect(() =>
      generateReport([
        storedDisplay(untracked),
        { ...storedDisplay(untracked), annotationUID: 'display-2' },
      ])
    ).toThrow('display-1 (DICOMSRDisplay) and display-2 (DICOMSRDisplay) (no tracking UID)');
  });

  it('lists an image of another study that a loaded study knows as other evidence, and refuses an unknown one', () => {
    const onPrior = () =>
      storedDisplay({
        ValueType: 'CONTAINER',
        ContentSequence: [
          {
            ValueType: 'SCOORD',
            GraphicType: 'POINT',
            GraphicData: [1, 2],
            ContentSequence: {
              ValueType: 'IMAGE',
              ReferencedSOPSequence: {
                ReferencedSOPClassUID: fx.CT_CLASS,
                ReferencedSOPInstanceUID: fx.priorSop(2),
              },
            },
          },
        ],
      });

    expect(() => generateReport([onPrior()])).toThrow(
      `whose study and series are not known, which its evidence must list: ${fx.priorSop(2)}`
    );

    DicomMetadataStore.addInstances([
      {
        StudyInstanceUID: fx.PRIOR_STUDY,
        SeriesInstanceUID: fx.PRIOR_SERIES,
        SOPInstanceUID: fx.priorSop(2),
        SOPClassUID: fx.CT_CLASS,
      },
    ]);
    const dataset = generateReport([onPrior()]);

    expect(dataset.StudyInstanceUID).toBe(fx.STUDY);
    expect(dataset.PertinentOtherEvidenceSequence).toEqual([
      {
        StudyInstanceUID: fx.PRIOR_STUDY,
        ReferencedSeriesSequence: [
          {
            SeriesInstanceUID: fx.PRIOR_SERIES,
            ReferencedSOPSequence: [
              { ReferencedSOPClassUID: fx.CT_CLASS, ReferencedSOPInstanceUID: fx.priorSop(2) },
            ],
          },
        ],
      },
    ]);
    expect(dataset.CurrentRequestedProcedureEvidenceSequence).toBeUndefined();
  });
});
