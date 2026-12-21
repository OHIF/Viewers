import i18n from 'i18next';
import { utils } from '@ohif/core';
import { processSeriesResults } from './qido';

const qidoSeries = (seriesDate, seriesInstanceUid) => ({
  '0020000E': { vr: 'UI', Value: [seriesInstanceUid] },
  '00080060': { vr: 'CS', Value: ['SR'] },
  '00200011': { vr: 'IS', Value: [1] },
  '00080021': { vr: 'DA', Value: [seriesDate] },
});

const uidsOf = series => series.map(({ seriesInstanceUid }) => seriesInstanceUid);

describe('processSeriesResults', () => {
  // The study list sorts the series again with `sortBySeriesDate`, when their
  // `seriesDate` is already in the display format, which a deployment can set.
  it.each([
    ['DD-MMM-YYYY', '19-Jan-2026'],
    ['DD.MM.YYYY', '19.01.2026'],
    ['MM/DD/YYYY', '01/19/2026'],
    ['YYYY/M/D', '2026/1/19'],
    ['DDMMYYYY', '19012026'],
  ])('gives series that can be sorted by date again with %s', async (localDateFormat, newest) => {
    await i18n.init({ lng: 'en', resources: { en: { Common: { localDateFormat } } } });

    const series = processSeriesResults([
      qidoSeries('20221216', '1.2.1'),
      qidoSeries('20260119', '1.2.2'),
      qidoSeries('20251203', '1.2.3'),
      qidoSeries('20220322', '1.2.4'),
    ]);
    const newestFirst = ['1.2.2', '1.2.3', '1.2.1', '1.2.4'];

    expect(series[0].seriesDate).toBe(newest);
    expect(uidsOf(series)).toEqual(newestFirst);
    expect(uidsOf(utils.sortBySeriesDate([...series]))).toEqual(newestFirst);
    expect(uidsOf(utils.sortBySeriesDate([...series].reverse()))).toEqual(newestFirst);
  });
});
