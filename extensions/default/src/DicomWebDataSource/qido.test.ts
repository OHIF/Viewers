import { processSeriesResults, seriesInStudy } from './qido';

// Only the value readers and the date format that the series results use.
jest.mock('@ohif/core', () => ({
  DICOMWeb: {
    getString: jest.requireActual('@ohif/core/src/DICOMWeb/getString').default,
    getName: jest.requireActual('@ohif/core/src/DICOMWeb/getName').default,
    getModalities: jest.requireActual('@ohif/core/src/DICOMWeb/getModalities').default,
  },
  utils: { formatDate: date => date },
}));

function qidoSeries(attributes = {}) {
  return {
    '0020000D': { vr: 'UI', Value: ['1.2.3'] },
    '0020000E': { vr: 'UI', Value: ['1.2.3.4'] },
    ...attributes,
  };
}

describe('qido series', () => {
  it('asks the series query for the RetrieveAETitle of each series', () => {
    const dicomWebClient = { searchForSeries: jest.fn() };

    seriesInStudy(dicomWebClient, '1.2.3');

    const [{ studyInstanceUID, queryParams }] = dicomWebClient.searchForSeries.mock.calls[0];
    expect(studyInstanceUID).toBe('1.2.3');
    expect(queryParams.includefield.split(',')).toContain('00080054');
  });

  it('keeps all the RetrieveAETitle values of a series', () => {
    const [series] = processSeriesResults([
      qidoSeries({ '00080054': { vr: 'AE', Value: ['PUBLICAE', 'MIRRORAE'] } }),
    ]);

    expect(series.retrieveAETitle).toEqual(['PUBLICAE', 'MIRRORAE']);
  });

  it('gives no RetrieveAETitle for a series without one', () => {
    const [series] = processSeriesResults([qidoSeries()]);

    expect(series.retrieveAETitle).toBeUndefined();
  });
});
