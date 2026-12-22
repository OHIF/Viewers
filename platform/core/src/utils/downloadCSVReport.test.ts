jest.mock('./downloadBlob', () => ({ downloadCsv: jest.fn() }));
jest.mock('../services/DicomMetadataStore/DicomMetadataStore', () => ({
  DicomMetadataStore: { getSeries: jest.fn() },
}));

import downloadCSVReport from './downloadCSVReport';
import { downloadCsv } from './downloadBlob';
import { DicomMetadataStore } from '../services/DicomMetadataStore/DicomMetadataStore';

/** A measurement of the series, with the report columns and values of its tool. */
function measurement(uid: string, label: string, columns: string[], values: unknown[]) {
  return {
    uid,
    label,
    referenceStudyUID: '1.2.3',
    referenceSeriesUID: '1.2.3.4',
    SOPInstanceUID: `${uid}.1`,
    getReport: () => ({ columns, values }),
  };
}

describe('the CSV report of the measurements', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (DicomMetadataStore.getSeries as jest.Mock).mockReturnValue({
      instances: [{ PatientID: 'P-7', PatientName: { Alphabetic: 'Doe^John' } }],
    });
  });

  it('keeps each value in its column, and a label or a text a text', () => {
    downloadCSVReport([
      measurement(
        'length',
        'Lesion #2, left',
        ['AnnotationType', 'Length', 'Unit', 'points'],
        ['Cornerstone:Length', 12.5, 'mm', '-1.5 2 3;4 5 6']
      ),
      measurement(
        'probe',
        '=HYPERLINK("http://x","y")',
        ['AnnotationType', 'Probe (HU)', 'Time (s)'],
        ['Cornerstone:Probe', -1000, '-0.50']
      ),
      measurement(
        'arrow',
        '',
        ['AnnotationType', 'Text'],
        ['Cornerstone:ArrowAnnote', 'two\nlines, "quoted"']
      ),
    ]);

    expect(downloadCsv).toHaveBeenCalledTimes(1);
    expect((downloadCsv as jest.Mock).mock.calls[0][1]).toEqual({
      filename: 'MeasurementReport.csv',
    });
    expect((downloadCsv as jest.Mock).mock.calls[0][0]).toBe(
      [
        'Patient ID,Patient Name,StudyInstanceUID,SeriesInstanceUID,SOPInstanceUID,Label,AnnotationType,Length,Unit,points,Probe (HU),Time (s),Text',
        // The name of the patient is one cell, the '#' does not end the file,
        // and a point list that starts with a minus sign stays a text.
        `P-7,"Doe, John",1.2.3,1.2.3.4,length.1,"Lesion #2, left",Cornerstone:Length,12.5,mm,'-1.5 2 3;4 5 6,,,`,
        // A negative number, and a text that is one, stay numbers; a formula does not run.
        `P-7,"Doe, John",1.2.3,1.2.3.4,probe.1,"'=HYPERLINK(""http://x"",""y"")",Cornerstone:Probe,,,,-1000,-0.50,`,
        // The columns that the arrow has no value for are empty.
        'P-7,"Doe, John",1.2.3,1.2.3.4,arrow.1,,Cornerstone:ArrowAnnote,,,,,,"two\nlines, ""quoted"""',
      ].join('\n')
    );
  });

  it('keeps measurements in input order when their metadata is no longer in the catalog', () => {
    (DicomMetadataStore.getSeries as jest.Mock).mockReturnValue(undefined);
    downloadCSVReport([
      measurement('9', 'One', ['Length'], [0]),
      measurement('1', 'Two', ['Area'], [2]),
    ]);
    expect((downloadCsv as jest.Mock).mock.calls[0][0].split('\n')).toEqual([
      'Patient ID,Patient Name,StudyInstanceUID,SeriesInstanceUID,SOPInstanceUID,Label,Length,Area',
      ',,1.2.3,1.2.3.4,9.1,One,0,',
      ',,1.2.3,1.2.3.4,1.1,Two,,2',
    ]);
  });

  it('downloads nothing when there is no measurement', () => {
    downloadCSVReport([]);
    expect(downloadCsv).not.toHaveBeenCalled();
  });
});
