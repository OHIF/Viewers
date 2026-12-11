import { calculateSUVScalingFactors } from '@cornerstonejs/calculate-suv';
import syncStartDateTime from './syncStartDateTime';

describe('syncStartDateTime', () => {
  it('replaces the time and keeps the date', () => {
    expect(syncStartDateTime('20200923105400.000', '060000')).toBe('20200923060000');
  });

  it('keeps a UTC offset', () => {
    expect(syncStartDateTime('20200923105400+0200', '0600')).toBe('202009230600+0200');
  });

  it('leaves a missing date-time or an empty time alone', () => {
    expect(syncStartDateTime(undefined, '060000')).toBeUndefined();
    expect(syncStartDateTime('20200923105400.000', '')).toBe('20200923105400.000');
  });

  it('makes an edited injection time change the SUV factor', () => {
    // The values of issue #6530: injection 10:54, scan 12:00, F-18 half-life.
    const instance = (start: { [key: string]: string }) => ({
      CorrectedImage: ['ATTN', 'DECY'],
      Units: 'BQML',
      RadionuclideHalfLife: 6586.2,
      RadionuclideTotalDose: 370000000,
      DecayCorrection: 'START',
      PatientWeight: 6,
      SeriesDate: '20200923',
      SeriesTime: '120000',
      AcquisitionDate: '20200923',
      AcquisitionTime: '120000',
      RadiopharmaceuticalStartTime: '105400.00',
      RadiopharmaceuticalStartDateTime: '20200923105400.00',
      ...start,
    });
    const suvbw = start => calculateSUVScalingFactors([instance(start)])[0].suvbw;

    const before = suvbw({});
    const after = suvbw({
      RadiopharmaceuticalStartTime: '060000',
      RadiopharmaceuticalStartDateTime: syncStartDateTime('20200923105400.00', '060000'),
    });

    // 4 h 54 min (17640 s) more decay: about 6.4 times the factor.
    expect(after / before).toBeCloseTo(Math.pow(2, 17640 / 6586.2), 6);
  });
});
