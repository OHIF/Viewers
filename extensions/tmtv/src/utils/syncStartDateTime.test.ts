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
});
