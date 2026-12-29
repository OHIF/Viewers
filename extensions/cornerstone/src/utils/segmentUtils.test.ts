import { cycle, segmentIndices } from './segmentUtils';

describe('navigation in presentation order', () => {
  const indices = [9, 260, 1];

  it.each([
    [undefined, 1, 9],
    [undefined, -1, 1],
    [27, 1, 9],
    [27, -1, 1],
    [0, 1, 9],
    [9, 1, 260],
    [260, -1, 9],
    [1, 1, 9],
    [9, -1, 1],
    [1, 0, 1],
    [260, 2, 9],
    [260, -2, 1],
    [9, 100, 260],
    [1, -100, 260],
  ])('from %s by %i visits %i', (current, step, expected) => {
    expect(cycle(indices, current, step)).toBe(expected);
  });

  it('navigates measurements by uid', () => {
    expect(cycle(['second', 'first'], 'first', 1)).toBe('second');
  });

  it('handles a single segment or no segments', () => {
    expect(cycle([4], 4, -1)).toBe(4);
    expect(cycle([4], 4, 1)).toBe(4);
    expect(cycle([], undefined, 1)).toBeUndefined();
  });

  it('leaves out background and deleted segments in the stored order', () => {
    const segments = { 0: {}, 9: {}, 260: {}, 1: {} };
    expect(segmentIndices({ segments, segmentOrder: [0, 9, 261, 260, 1] })).toEqual(indices);
    expect(segmentIndices({ segments })).toEqual([1, 9, 260]);
  });
});
