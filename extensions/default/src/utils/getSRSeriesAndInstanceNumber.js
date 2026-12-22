const MIN_SR_SERIES_NUMBER = 4700;

const toFinite = value => {
  const number = Number(Array.isArray(value) ? value[0] : value);
  return value !== null && value !== undefined && value !== '' && Number.isFinite(number)
    ? number
    : undefined;
};

/**
 * The next free series number above the series of a modality, and above
 * `minSeriesNumber`. A display set without a series number is not counted.
 */
export function getNextSeriesNumber({ displaySetService, modality, minSeriesNumber }) {
  const activeDisplaySets = displaySetService.getActiveDisplaySets();
  const modalitySeriesNumbers = activeDisplaySets
    .filter(ds => ds.Modality === modality)
    .map(ds => toFinite(ds.SeriesNumber))
    .filter(number => number !== undefined);
  const maxSeriesNumber = Math.max(...modalitySeriesNumbers, minSeriesNumber);

  const allSeriesNumbers = new Set(
    activeDisplaySets.map(ds => toFinite(ds.SeriesNumber)).filter(number => number !== undefined)
  );

  let finalSeriesNumber = maxSeriesNumber + 1;
  while (allSeriesNumbers.has(finalSeriesNumber)) {
    finalSeriesNumber++;
  }

  return { SeriesNumber: finalSeriesNumber, InstanceNumber: 1 };
}

/**
 * The series number and the instance number of a new report: in a new SR
 * series without `SeriesInstanceUid`, else after every report of that series.
 *
 * Each stored report is a display set of its own, so the instance number
 * counts the instances of every SR display set of the series: one more than
 * the highest instance number, and more than the number of instances when
 * some have none. `referenceDisplaySet` is the display set of the newest
 * report of the series.
 */
export function getSRSeriesAndInstanceNumber({ displaySetService, SeriesInstanceUid = undefined }) {
  const nextSeries = () =>
    getNextSeriesNumber({
      displaySetService,
      modality: 'SR',
      minSeriesNumber: MIN_SR_SERIES_NUMBER,
    });
  if (!SeriesInstanceUid) {
    return nextSeries();
  }

  const seriesDisplaySets =
    displaySetService.getDisplaySetsForSeries?.(SeriesInstanceUid) ??
    displaySetService
      .getActiveDisplaySets()
      .filter(ds => ds.SeriesInstanceUID === SeriesInstanceUid);
  const srDisplaySets = seriesDisplaySets.filter(ds => ds.Modality === 'SR');
  const SeriesNumber = srDisplaySets
    .map(ds => toFinite(ds.SeriesNumber ?? ds.instance?.SeriesNumber))
    .find(number => number !== undefined);
  if (!srDisplaySets.length || SeriesNumber === undefined) {
    return nextSeries();
  }

  const instancesByUID = new Map();
  for (const displaySet of srDisplaySets) {
    for (const instance of [...(displaySet.instances ?? []), displaySet.instance]) {
      if (instance?.SOPInstanceUID && !instancesByUID.has(instance.SOPInstanceUID)) {
        instancesByUID.set(instance.SOPInstanceUID, { instance, displaySet });
      }
    }
  }

  let maxInstanceNumber = 0;
  let referenceDisplaySet = srDisplaySets[0];
  for (const { instance, displaySet } of instancesByUID.values()) {
    const number = toFinite(instance.InstanceNumber);
    if (number !== undefined && number >= maxInstanceNumber) {
      maxInstanceNumber = number;
      referenceDisplaySet = displaySet;
    }
  }

  return {
    SeriesNumber,
    InstanceNumber: Math.max(maxInstanceNumber, instancesByUID.size) + 1,
    referenceDisplaySet,
  };
}
