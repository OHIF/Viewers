import getSeriesConfiguration from './getSeriesConfiguration';

describe('getSeriesConfiguration', () => {
  const config = {
    thumbnailRendering: 'thumbnail',
    thumbnailRequestStrategy: 'bulkDataRetrieve',
    configurationByAe: { PUBLICAE: { thumbnailRendering: 'rendered' } },
  };

  it.each([['publicae'], [' PUBLICAE '], [['OTHERAE', 'PublicAE']]])(
    'replaces the data source settings with the entry of the series AE %j',
    retrieveAETitle => {
      expect(getSeriesConfiguration(config, retrieveAETitle)).toMatchObject({
        thumbnailRendering: 'rendered',
        thumbnailRequestStrategy: 'bulkDataRetrieve',
      });
    }
  );

  it.each([[undefined], ['OTHERAE'], [[]]])(
    'returns the data source configuration for a series on AE %j',
    retrieveAETitle => {
      expect(getSeriesConfiguration(config, retrieveAETitle)).toBe(config);
    }
  );

  it('returns the data source configuration when it has no configurationByAe', () => {
    const configWithoutAes = { thumbnailRendering: 'thumbnail' };

    expect(getSeriesConfiguration(configWithoutAes, 'PUBLICAE')).toBe(configWithoutAes);
  });

  it('does not change the data source configuration', () => {
    getSeriesConfiguration(config, 'PUBLICAE');

    expect(config.thumbnailRendering).toBe('thumbnail');
  });
});
