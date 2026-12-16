import { hasPerFrameFunctionalGroups } from './hasPerFrameFunctionalGroups';

describe('hasPerFrameFunctionalGroups', () => {
  it('accepts the inline items, also the dcmjs 1.x one-item object', () => {
    expect(hasPerFrameFunctionalGroups({ PerFrameFunctionalGroupsSequence: [{}, {}] })).toBe(true);
    expect(
      hasPerFrameFunctionalGroups({ PerFrameFunctionalGroupsSequence: { length: 1, 0: {} } })
    ).toBe(true);
  });

  it('rejects a missing, empty or bulk data sequence, so the Part 10 fetch supplies it', () => {
    expect(hasPerFrameFunctionalGroups({})).toBe(false);
    expect(hasPerFrameFunctionalGroups({ PerFrameFunctionalGroupsSequence: [] })).toBe(false);
    expect(
      hasPerFrameFunctionalGroups({
        PerFrameFunctionalGroupsSequence: { BulkDataURI: 'https://server/bulk' },
      })
    ).toBe(false);
  });
});
