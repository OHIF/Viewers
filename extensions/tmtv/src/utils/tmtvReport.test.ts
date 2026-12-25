jest.mock('@ohif/core', () => ({
  utils: { downloadCsv: jest.fn(), csvRow: jest.requireActual('@ohif/core/src/utils/csv').csvRow },
}));

import { utils } from '@ohif/core';
import createAndDownloadTMTVReport, { buildTMTVReportCSV } from './createAndDownloadTMTVReport';
import { buildSegmentationReport, getReportMasks, type ReportContext } from './tmtvReport';

/** The statistics that the segmentation panel names, as the e2e TMTV CSV report expects them. */
const STAT_NAMES = [
  'min',
  'minLPS',
  'max',
  'maxLPS',
  'mean',
  'stdDev',
  'count',
  'median',
  'skewness',
  'kurtosis',
  'peakValue',
  'peakLPS',
  'volume',
  'lesionGlycolysis',
  'center',
];

const instance = {
  Modality: 'PT',
  PatientID: '202009231',
  PatientName: { Alphabetic: 'Water^Phantom' },
  StudyInstanceUID: '1.2.3',
  SeriesInstanceUID: '1.2.3.4',
  StudyDate: '20200923',
};

const displaySets = {
  pt: { displaySetInstanceUID: 'pt', Modality: 'PT', imageIds: ['pt:1', 'pt:2'] },
  ct: { displaySetInstanceUID: 'ct', Modality: 'CT', imageIds: ['ct:1'] },
};

const context: ReportContext = {
  displaySetService: {
    getDisplaySetByUID: (id: string) => displaySets[id],
  } as unknown as ReportContext['displaySetService'],
  getInstance: imageId => (imageId === 'pt:1' ? instance : undefined),
  formatPatientName: () => 'Water Phantom',
};

function segmentationWithStats(segmentationId: string, displaySetId = 'pt') {
  const namedStats = {};
  STAT_NAMES.forEach((name, order) => {
    const value = name.endsWith('LPS') || name === 'center' ? [1.5, -2, 3] : order + 0.5;
    namedStats[name] = { name, label: name, value, unit: 'SUV', order };
  });
  return {
    segmentationId,
    label: `Segmentation ${segmentationId}`,
    source: { displaySetId },
    segments: {
      1: { cachedStats: { namedStats, dimensionGroupNumber: 1, bidirectional: { value: {} } } },
    },
    representationData: { Labelmap: { referencedImageIds: ['pt:1'] } },
  };
}

describe('the TMTV report', () => {
  it('has one column per statistic of the first segment, and the patient and study', () => {
    const row = buildSegmentationReport(segmentationWithStats('s1'), context);
    expect(Object.keys(row).sort()).toEqual(
      [
        'id',
        'label',
        ...STAT_NAMES,
        'PatientID',
        'PatientName',
        'StudyInstanceUID',
        'SeriesInstanceUID',
        'StudyDate',
      ].sort()
    );
    expect(row.max).toBe(STAT_NAMES.indexOf('max') + 0.5);
    expect(row.PatientName).toBe('Water Phantom');
  });

  it('writes a CSV whose header is the e2e header, with no object in a cell', () => {
    const segReport = {
      s1: buildSegmentationReport(segmentationWithStats('s1'), context),
      s2: buildSegmentationReport(segmentationWithStats('s2'), context),
    };
    const csv = buildTMTVReportCSV(segReport, [
      { key: 'Total Lesion Glycolysis', value: { tlg: '1.0000' } },
    ]);
    const [header, firstRow] = csv.split('\n');

    expect(header.split(',').sort().join(',')).toBe(
      'PatientID,PatientName,SeriesInstanceUID,StudyDate,StudyInstanceUID,center,count,id,kurtosis,label,lesionGlycolysis,max,maxLPS,mean,median,min,minLPS,peakLPS,peakValue,skewness,stdDev,volume'
    );
    expect(firstRow.split(',')).toHaveLength(header.split(',').length);
    expect(firstRow).toContain('1.5 -2 3');
    expect(csv).toContain('Water Phantom');
    expect(csv).toContain('Patient ID,202009231');
    expect(csv).toContain('Study Date,20200923');
    expect(csv).toContain('Total Lesion Glycolysis,tlg,1.0000');
    expect(csv).not.toContain('[object Object]');
  });

  it('keeps each value in its column, and a name or a label a text', () => {
    const csv = buildTMTVReportCSV(
      {
        s1: {
          id: 's1',
          label: '=1+1',
          min: -0.5,
          minLPS: [-1.5, 2, 3],
          PatientID: '0042',
          PatientName: 'Doe, John',
          StudyDate: '20200923',
        },
      },
      [{ key: 'Total Metabolic Tumor Volume', value: { tmtv: 7.25, unit: 'mL' } }]
    );
    expect(csv).toBe(
      [
        'id,label,min,minLPS,PatientID,PatientName,StudyDate',
        // A formula does not run, a point that starts with a minus sign stays a
        // text, and a name with a comma is one cell.
        `s1,'=1+1,-0.5,'-1.5 2 3,0042,"Doe, John",20200923`,
        '',
        '',
        '',
        'Patient ID,0042',
        'Study Date,20200923',
        '',
        'Total Metabolic Tumor Volume,tmtv,7.25,unit,mL',
      ].join('\n')
    );
  });

  it('writes an empty cell for a patient or a study date that the images do not name', () => {
    const csv = buildTMTVReportCSV({ s1: { id: 's1', label: 'Lesion' } }, []);
    expect(csv).toContain('Patient ID,\nStudy Date,\n');
    expect(csv).not.toContain('undefined');
  });

  it('downloads the CSV under the patient id', () => {
    createAndDownloadTMTVReport({
      rows: { s1: buildSegmentationReport(segmentationWithStats('s1'), context) },
      tmtv: 1.5,
      tlg: 10,
    });
    expect(utils.downloadCsv).toHaveBeenCalledWith(expect.stringContaining('PatientID'), {
      filename: '202009231_tmtv.csv',
    });
  });

  it('uses mL for both the individual lesions and their union, preserving native overlap handling', () => {
    const mask = segmentationWithStats('s1');
    Object.assign(mask.segments[1].cachedStats.namedStats, {
      volume: { value: 6500, unit: 'mm³' },
      lesionGlycolysis: { value: 32500, unit: 'mm³·SUV' },
    });
    const row = buildSegmentationReport(mask, context);
    expect(row).toMatchObject({ volume: 6.5, lesionGlycolysis: 32.5 });
    createAndDownloadTMTVReport({ rows: { s1: row, s2: { ...row, id: 's2' } }, tmtv: 7, tlg: 35 });
    const csv = (utils.downloadCsv as jest.Mock).mock.calls.at(-1)[0];
    expect(csv).toContain('Total Metabolic Tumor Volume,tmtv,7,unit,mL');
    expect(csv).toContain('Total Lesion Glycolysis,tlg,35,unit,SUV·mL');
  });

  it('leaves out a size that is no volume, and values of images in different units', () => {
    const mask = segmentationWithStats('s1');
    Object.assign(mask.segments[1].cachedStats.namedStats, {
      volume: { value: 6500, unit: 'voxels' },
      lesionGlycolysis: { value: 32500, unit: 'voxels·SUV' },
      mean: { value: 104.5, unit: 'unknown' },
      count: { value: 6500, unit: null },
    });
    const row = buildSegmentationReport(mask, context);
    // The columns stay: a number of voxels must not read as mL.
    expect(Object.keys(row)).toEqual(
      expect.arrayContaining(['volume', 'lesionGlycolysis', 'mean'])
    );
    expect(row).toMatchObject({ volume: undefined, lesionGlycolysis: undefined, mean: undefined });
    expect(row.count).toBe(6500);
    expect(buildTMTVReportCSV({ s1: row }, [])).not.toContain('104.5');
  });

  it('leaves preconverted values unchanged and omits uncalibrated TLG', () => {
    const mask = segmentationWithStats('s1');
    Object.assign(mask.segments[1].cachedStats.namedStats, { volume: { value: 2.5, unit: 'mL' } });
    const row = buildSegmentationReport(mask, context);
    expect(row.volume).toBe(2.5);
    createAndDownloadTMTVReport({ rows: { s1: row }, tmtv: 2.5 });
    expect((utils.downloadCsv as jest.Mock).mock.calls.at(-1)[0]).not.toContain(
      'Total Lesion Glycolysis'
    );
  });

  it('keeps a segmentation that has no statistics yet as its id and label', () => {
    const row = buildSegmentationReport(
      { segmentationId: 'empty', label: 'Empty', source: { displaySetId: 'ct' } },
      context
    );
    expect(row).toEqual({ id: 'empty', label: 'Empty' });
  });
});

describe('getReportMasks', () => {
  const lesion = segmentationWithStats('lesion');
  it('selects only labelmaps from the assigned PET series', () => {
    const candidates = [
      lesion,
      segmentationWithStats('other', 'pet-before-correction'),
      segmentationWithStats('ct', 'ct'),
      { ...lesion, representationData: {} },
      { ...lesion, source: undefined },
    ];
    expect(getReportMasks(candidates, 'pt', () => true)).toEqual([lesion]);
  });

  it('omits empty masks and waits for every nonempty mask to have current statistics', () => {
    const pending = { ...segmentationWithStats('pending'), segments: { 1: {} } };
    expect(getReportMasks([lesion, pending], 'pt', () => false)).toEqual([lesion]);
    expect(getReportMasks([lesion, pending], 'pt', id => id === 'pending')).toBeUndefined();
  });
});
