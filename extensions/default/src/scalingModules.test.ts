import { DicomMetadataStore, classes, utils } from '@ohif/core';
import dcmjs from 'dcmjs';

import init from './init';

jest.mock('@ohif/ui-next', () => ({ ActiveThemeProvider: () => null }));
jest.mock('./hangingprotocols', () => ({ registerHangingProtocolAttributes: jest.fn() }));

const study = '1.2.826.0.1.3680043.2.1125.9001';
const injection = {
  RadionuclideHalfLife: 6586.2,
  RadionuclideTotalDose: 370e6,
  RadiopharmaceuticalStartTime: '090000',
};
let seriesCount = 0;

beforeAll(() => {
  const services = {
    toolbarService: { registerEventForToolbarUpdate: jest.fn() },
    cineService: { EVENTS: { CINE_STATE_CHANGED: 'cine' } },
  };
  init({
    servicesManager: { services },
    appConfig: {},
    hotkeysManager: {},
  } as unknown as Parameters<typeof init>[0]);
});

function addSeries(...overrides: Record<string, unknown>[]) {
  const series = `${study}.${++seriesCount}`;
  const ids = overrides.map(
    (_, index) =>
      `wadors:https://example.invalid/studies/${study}/series/${series}/instances/${series}.${index + 1}/frames/`
  );
  const instances = overrides.map((instance, index) => {
    const item = {
      StudyInstanceUID: study,
      SeriesInstanceUID: series,
      SOPInstanceUID: `${series}.${index + 1}`,
      Modality: 'PT',
      Units: 'BQML',
      CorrectedImage: ['DECY', 'ATTN'],
      DecayCorrection: 'START',
      PatientWeight: 70,
      SeriesDate: '20240101',
      SeriesTime: '100000',
      AcquisitionDate: '20240101',
      AcquisitionTime: '100000',
      RadiopharmaceuticalInformationSequence: [{ ...injection }],
      ...instance,
    };
    // The DICOMweb source stores a non-enumerable reference to the first frame.
    return Object.defineProperty(item, 'imageId', {
      value: ids[index] + '1',
      configurable: true,
      writable: true,
    });
  });
  DicomMetadataStore.addInstances(instances, true);
  return {
    scaling: (index = 0, frame = 1) =>
      classes.MetadataProvider.get('scalingModule', ids[index] + frame),
    edit: (values: Record<string, unknown>) =>
      DicomMetadataStore.updateMetadataForSeries(study, series, values),
  };
}

describe('scaling modules', () => {
  it('sets and replaces the scale on every frame of each PET instance', () => {
    const { scaling, edit } = addSeries({ NumberOfFrames: 3 }, { NumberOfFrames: 2 });
    const scale = scaling().suvbw;
    expect(scale).toBeGreaterThan(0);
    expect(scaling(0, 3)).toEqual(scaling());
    expect(scaling(1, 2)).toEqual(scaling());
    edit({ PatientWeight: '80' });
    expect(scaling(0, 2).suvbw).toBeCloseTo((scale * 80) / 70, 10);
    expect(scaling(1, 2)).toEqual(scaling());
    edit({ PatientWeight: '' });
    expect(scaling(0, 3)).toEqual({});
    expect(scaling(1, 2)).toEqual({});
  });

  it.each([
    { PatientWeight: '' },
    { PatientWeight: '-3' },
    { RadiopharmaceuticalInformationSequence: { ...injection, RadionuclideTotalDose: '' } },
    { RadiopharmaceuticalInformationSequence: { ...injection, RadionuclideHalfLife: '0' } },
    { RadiopharmaceuticalInformationSequence: { ...injection, RadionuclideHalfLife: '0.00001' } },
  ])(
    'replaces every old factor on an invalid edit and recovers on the next valid edit (%j)',
    change => {
      const { scaling, edit } = addSeries({}, {});
      const initial = scaling();
      expect(initial.suvbw).toBeGreaterThan(0);
      edit(change);
      expect(scaling(0)).toEqual({});
      expect(scaling(1)).toEqual({});
      edit({ PatientWeight: 70, RadiopharmaceuticalInformationSequence: injection });
      expect(scaling(0)).toEqual(initial);
      expect(scaling(1)).toEqual(initial);
    }
  );

  it('overrides the per-instance library fallback if the series has inconsistent metadata', () => {
    const { scaling } = addSeries({}, { SeriesTime: '100200' });
    expect(scaling(0)).toEqual({});
    expect(scaling(1)).toEqual({});
  });

  it.each(['NONE', 'ADMIN'])(
    'never applies the START formula to %s decay correction',
    DecayCorrection => {
      const { scaling } = addSeries({ DecayCorrection });
      expect(scaling()).toEqual({});
    }
  );

  it('uses inline PET private values from a naturalized DICOMweb object', async () => {
    const instance = dcmjs.data.DicomMetaDictionary.naturalizeDataset({
      '70530011': { vr: 'LO', Value: ['Philips PET Private Group'] },
      '70531100': { vr: 'UN', InlineBinary: btoa('0.00038 ') },
    });
    await utils.resolveBulkDataTags([instance]);
    const { scaling } = addSeries({
      ...instance,
      Units: 'CNTS',
      PatientSize: 1.7,
      PatientSex: 'M',
    });
    expect(scaling()).toEqual({ suvbw: 0.00038 });
  });

  it('does not label a different stored SUV normalization as SUVbw', () => {
    expect(addSeries({ Units: 'GML', SUVType: 'LBM' }).scaling()).toEqual({});
    expect(addSeries({ Units: 'GML', PatientSize: 1.7, PatientSex: 'M' }).scaling()).toEqual({
      suvbw: 1,
    });
  });

  it('covers each RTDOSE instance using its own scaling attributes', () => {
    const { scaling } = addSeries(
      {
        Modality: 'RTDOSE',
        DoseGridScaling: '0.2',
        DoseUnits: 'GY',
        DoseSummationType: 'PLAN',
        NumberOfFrames: 3,
      },
      { Modality: 'RTDOSE', DoseGridScaling: 0.3, NumberOfFrames: 3 }
    );
    expect(scaling(0, 2)).toMatchObject({
      DoseGridScaling: 0.2,
      DoseUnit: 'GY',
      DoseSummation: 'PLAN',
    });
    expect(scaling(1, 3).DoseGridScaling).toBe(0.3);
  });
});
