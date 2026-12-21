import getAreaDisplayText from './getAreaDisplayText';

describe('getAreaDisplayText', () => {
  it('shows a computed area with its unit', () => {
    expect(getAreaDisplayText(7.456, 'mm²')).toBe('7.46 mm²');
  });

  it('shows a computed area of 0 when the unit is set', () => {
    expect(getAreaDisplayText(0, 'mm²')).toBe('0 mm²');
  });

  it('shows an area restored from an SR value that has no unit', () => {
    expect(getAreaDisplayText(12.5)).toBe('12.5 ');
  });

  it('hides the 0 placeholder seeded before the stats are computed', () => {
    expect(getAreaDisplayText(0)).toBeUndefined();
    expect(getAreaDisplayText(0, null)).toBeUndefined();
  });

  it('hides a missing area', () => {
    expect(getAreaDisplayText(undefined, 'mm²')).toBeUndefined();
    expect(getAreaDisplayText(NaN, 'mm²')).toBeUndefined();
  });
});
