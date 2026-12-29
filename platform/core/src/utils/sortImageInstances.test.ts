import { sortImageInstances } from './sortStudy';

const image = (SOPInstanceUID: string, InstanceNumber: number) => ({
  SOPInstanceUID,
  InstanceNumber,
  SeriesInstanceUID: 'series-1',
});

describe('sortImageInstances', () => {
  it('orders only the supplied list and returns it', () => {
    const other = [image('c', 3), image('a', 1), image('b', 2)];
    const copy = [...other];
    expect(sortImageInstances(copy)).toBe(copy);
    expect(copy.map(i => i.SOPInstanceUID)).toEqual(['a', 'b', 'c']);
    expect(other.map(i => i.SOPInstanceUID)).toEqual(['c', 'a', 'b']);
  });

  it('uses position for a reconstructable set, with the instance order as fallback', () => {
    const instances = [1, 2, 3].map(n => ({
      ...image(String(n), n),
      ImagePositionPatient: [0, 0, n],
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    }));
    expect(
      sortImageInstances([...instances], { isReconstructable: true }).map(i => i.InstanceNumber)
    ).toEqual([3, 2, 1]);
    expect(
      sortImageInstances([...instances], { isReconstructable: false }).map(i => i.InstanceNumber)
    ).toEqual([1, 2, 3]);
    expect(
      sortImageInstances([image('b', 2), image('a', 1)], { isReconstructable: true }).map(
        i => i.InstanceNumber
      )
    ).toEqual([1, 2]);
  });

  it('falls back to instance order if any position is incomplete', () => {
    const slices = [3, 2, 1].map(index => ({
      ...image(String(index), index),
      ImagePositionPatient: index === 2 ? undefined : [0, 0, index],
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    }));
    expect(
      sortImageInstances(slices, { isReconstructable: true }).map(i => i.InstanceNumber)
    ).toEqual([1, 2, 3]);
  });

  it('honours a customized sort function before the fallback', () => {
    const ordered = sortImageInstances([image('b', 2), image('a', 1), image('c', 3)], {
      criteria: {
        sortFunctions: { descending: (a, b) => b.InstanceNumber - a.InstanceNumber },
        defaultSortFunctionName: 'descending',
      },
    });
    expect(ordered.map(i => i.SOPInstanceUID)).toEqual(['c', 'b', 'a']);
  });

  it('is a stable base a rule comparator can defer to by returning zero', () => {
    const base = sortImageInstances([image('c', 3), image('b', 2), image('a', 1)]);
    const ordered = [...base].sort(
      (a, b) => Number(b.SOPInstanceUID === 'c') - Number(a.SOPInstanceUID === 'c')
    );
    expect(ordered.map(i => i.SOPInstanceUID)).toEqual(['c', 'a', 'b']);
  });
});
