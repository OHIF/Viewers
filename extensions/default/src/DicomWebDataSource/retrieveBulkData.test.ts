import retrieveBulkData from './retrieveBulkData';

describe('retrieveBulkData', () => {
  it('returns and caches a single-part ArrayBuffer response', async () => {
    const buffer = new Uint8Array([1]).buffer;
    const client = {
      retrieveBulkData: jest.fn().mockResolvedValue(buffer),
    };
    const value: { BulkDataURI: string; Value?: ArrayBuffer } = {
      BulkDataURI: 'https://example.com/bulk/70531000',
    };

    await expect(retrieveBulkData.call(client, value)).resolves.toBe(buffer);
    expect(value.Value).toBe(buffer);
    expect(client.retrieveBulkData).toHaveBeenCalledWith(
      expect.objectContaining({
        multipart: false,
        BulkDataURI: value.BulkDataURI,
      })
    );
  });

  it('still selects the non-empty buffer from a multipart response', async () => {
    const buffer = new Uint8Array([2]).buffer;
    const client = {
      retrieveBulkData: jest.fn().mockResolvedValue([new ArrayBuffer(0), buffer]),
    };
    const value: { BulkDataURI: string; Value?: ArrayBuffer } = {
      BulkDataURI: 'https://example.com/bulk/70531009',
    };

    await expect(retrieveBulkData.call(client, value)).resolves.toBe(buffer);
    expect(value.Value).toBe(buffer);
  });

  it('asks for the given media type first, with octet-stream as the fallback', async () => {
    const buffer = new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer;
    const client = {
      retrieveBulkData: jest.fn().mockResolvedValue([buffer]),
    };
    const value: { BulkDataURI: string; Value?: ArrayBuffer } = {
      BulkDataURI: 'https://example.com/bulk/00420011',
    };

    await expect(
      retrieveBulkData.call(client, value, { mediaType: 'application/pdf' })
    ).resolves.toBe(buffer);
    expect(client.retrieveBulkData).toHaveBeenCalledWith(
      expect.objectContaining({
        BulkDataURI: value.BulkDataURI,
        mediaTypes: [{ mediaType: 'application/pdf' }, { mediaType: 'application/octet-stream' }],
      })
    );
  });

  it.each([
    ['an empty (204) response', []],
    ['only empty parts', [new ArrayBuffer(0)]],
    ['no bytes', [{ BulkDataURI: 'https://example.com/bulk/70531000' }]],
  ])('gives undefined for %s', async (_name, response) => {
    const client = {
      retrieveBulkData: jest.fn().mockResolvedValue(response),
    };
    const value: { BulkDataURI: string; Value?: ArrayBuffer } = {
      BulkDataURI: 'https://example.com/bulk/70531000',
    };

    await expect(retrieveBulkData.call(client, value)).resolves.toBeUndefined();
    expect(value.Value).toBeUndefined();
  });
});
