import RetrieveMetadataLoaderAsync from './retrieveMetadataLoaderAsync';

describe('RetrieveMetadataLoaderAsync', () => {
  it('asks the series query for the RetrieveAETitle of each series', async () => {
    const client = { searchForSeries: jest.fn().mockResolvedValue([]) };
    const loader = new RetrieveMetadataLoaderAsync(client, '1.2.3');

    for (const preLoader of loader.getPreLoaders()) {
      await preLoader();
    }

    const [{ studyInstanceUID, queryParams }] = client.searchForSeries.mock.calls[0];
    expect(studyInstanceUID).toBe('1.2.3');
    expect(queryParams.includefield.split(',')).toContain('00080054');
  });
});
