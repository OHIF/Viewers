import { getNextSeriesNumber, getSRSeriesAndInstanceNumber } from './getSRSeriesAndInstanceNumber';

const report = (displaySetInstanceUID, SOPInstanceUID, InstanceNumber, extra = {}) => {
  const instance = { SOPInstanceUID, InstanceNumber, SeriesNumber: 4701 };
  return {
    displaySetInstanceUID,
    Modality: 'SR',
    SeriesInstanceUID: 'sr-series',
    SeriesNumber: 4701,
    instances: [instance],
    instance,
    ...extra,
  };
};

function serviceOf(displaySets) {
  return {
    getActiveDisplaySets: () => displaySets,
    getDisplaySetsForSeries: uid => displaySets.filter(ds => ds.SeriesInstanceUID === uid),
  };
}

describe('getSRSeriesAndInstanceNumber', () => {
  it('numbers a report after the highest instance number of every report of the series', () => {
    // One display set for each stored report: counting one display set gave 2.
    const first = report('ds-1', 'sop-1', 1);
    const third = report('ds-3', 'sop-3', 7);
    const second = report('ds-2', 'sop-2', 2);
    const displaySetService = serviceOf([
      first,
      third,
      second,
      { Modality: 'CT', SeriesNumber: 1 },
    ]);

    expect(
      getSRSeriesAndInstanceNumber({ displaySetService, SeriesInstanceUid: 'sr-series' })
    ).toEqual({ SeriesNumber: 4701, InstanceNumber: 8, referenceDisplaySet: third });
  });

  it('counts the instances when the reports carry no instance number', () => {
    const displaySetService = serviceOf([
      report('ds-1', 'sop-1', undefined),
      report('ds-2', 'sop-2', ''),
      report('ds-3', 'sop-3', 'not a number'),
    ]);

    expect(
      getSRSeriesAndInstanceNumber({ displaySetService, SeriesInstanceUid: 'sr-series' })
        .InstanceNumber
    ).toBe(4);
  });

  it('counts an instance that two display sets hold once', () => {
    const shared = report('ds-1', 'sop-1', 1);
    const displaySetService = serviceOf([shared, { ...shared, displaySetInstanceUID: 'ds-2' }]);

    expect(
      getSRSeriesAndInstanceNumber({ displaySetService, SeriesInstanceUid: 'sr-series' })
        .InstanceNumber
    ).toBe(2);
  });

  it('starts a new series for a series that has no report', () => {
    const displaySetService = serviceOf([report('ds-1', 'sop-1', 1)]);

    expect(
      getSRSeriesAndInstanceNumber({ displaySetService, SeriesInstanceUid: 'other-series' })
    ).toEqual({ SeriesNumber: 4702, InstanceNumber: 1 });
  });

  it('starts a new series without a series', () => {
    const displaySetService = serviceOf([]);

    expect(getSRSeriesAndInstanceNumber({ displaySetService })).toEqual({
      SeriesNumber: 4701,
      InstanceNumber: 1,
    });
  });

  it('starts a new series when the reports of the series have no series number', () => {
    const noNumber = report('ds-1', 'sop-1', 1, { SeriesNumber: undefined });
    noNumber.instance.SeriesNumber = undefined;
    const displaySetService = serviceOf([noNumber]);

    expect(
      getSRSeriesAndInstanceNumber({ displaySetService, SeriesInstanceUid: 'sr-series' })
    ).toEqual({ SeriesNumber: 4701, InstanceNumber: 1 });
  });
});

describe('getNextSeriesNumber', () => {
  it('skips the numbers that other series use and ignores display sets without one', () => {
    const displaySetService = serviceOf([
      { Modality: 'SR', SeriesNumber: 4705 },
      { Modality: 'SR' },
      { Modality: 'CT', SeriesNumber: 4706 },
    ]);

    expect(
      getNextSeriesNumber({ displaySetService, modality: 'SR', minSeriesNumber: 4700 })
    ).toEqual({ SeriesNumber: 4707, InstanceNumber: 1 });
  });
});
