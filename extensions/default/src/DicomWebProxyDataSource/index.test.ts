import { createDicomWebProxyApi } from './index';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import { fetchConfigJson } from '../utils/secureConfigFetch';

jest.mock('@cornerstonejs/dicom-image-loader', () => ({
  __esModule: true,
  default: { prefetchPart10Instance: jest.fn() },
}));

jest.mock('../utils/secureConfigFetch', () => ({
  resolveConfigFetchPolicy: (url: string) => url,
  fetchConfigJson: jest.fn(),
}));

describe('DicomWebProxyDataSource retrieve', () => {
  it('forwards the retrieve methods that loaders call to the delegate', async () => {
    (fetchConfigJson as jest.Mock).mockResolvedValue({
      servers: {
        dicomWeb: [{ name: 'fetched', qidoRoot: '/dicomweb', wadoRoot: '/dicomweb' }],
      },
    });
    const proxy = createDicomWebProxyApi({ name: 'dicomwebproxy' }, {
      services: { userAuthenticationService: { getAuthorizationHeader: () => ({}) } },
    } as never);
    await proxy.initialize({ params: {}, query: new URLSearchParams({ url: '/config' }) });

    const prefetch = proxy.retrieve.prefetchInstanceFrames({ instance: undefined, imageId: '' });

    // The delegate answers a request it cannot serve with its no-op result.
    await expect(prefetch.done).resolves.toBe(false);
    // RT and SR loaders call bulkDataURI; the microscopy handler needs the client.
    expect(proxy.retrieve.bulkDataURI).toEqual(expect.any(Function));
    expect(proxy.retrieve.getWadoDicomWebClient()).toBeDefined();
  });

  it('retrieves Part 10 through the configured client of the delegate', async () => {
    (fetchConfigJson as jest.Mock).mockResolvedValue({
      servers: { dicomWeb: [{ name: 'fetched', qidoRoot: '/q', wadoRoot: '/w' }] },
    });
    const proxy = createDicomWebProxyApi({ name: 'dicomwebproxy' }, {
      services: { userAuthenticationService: { getAuthorizationHeader: () => ({}) } },
    } as never);
    const instance = { StudyInstanceUID: '1', SeriesInstanceUID: '2', SOPInstanceUID: '3' };

    await expect(proxy.retrieve.part10({ instance })).rejects.toThrow(/not initialized/);

    await proxy.initialize({ params: {}, query: new URLSearchParams({ url: '/config' }) });
    const client = proxy.retrieve.getWadoDicomWebClient();
    const bytes = new Uint8Array([1, 2]).buffer;
    client.retrieveInstance = jest.fn().mockResolvedValue(bytes);
    const controller = new AbortController();

    await expect(proxy.retrieve.part10({ instance, signal: controller.signal })).resolves.toBe(
      bytes
    );
    expect(client.retrieveInstance).toHaveBeenCalledWith({
      studyInstanceUID: '1',
      seriesInstanceUID: '2',
      sopInstanceUID: '3',
    });
    controller.abort();
    await expect(
      proxy.retrieve.part10({ instance, signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('keeps the loadMultiframeAsPart10: false opt-out of the delegate', async () => {
    (fetchConfigJson as jest.Mock).mockResolvedValue({
      servers: {
        dicomWeb: [
          { name: 'fetched', qidoRoot: '/q', wadoRoot: '/w', loadMultiframeAsPart10: false },
        ],
      },
    });
    const proxy = createDicomWebProxyApi({ name: 'dicomwebproxy' }, {
      services: { userAuthenticationService: { getAuthorizationHeader: () => ({}) } },
    } as never);
    await proxy.initialize({ params: {}, query: new URLSearchParams({ url: '/config' }) });
    const instance = { StudyInstanceUID: '1', SeriesInstanceUID: '2', SOPInstanceUID: '3' };

    const prefetch = proxy.retrieve.prefetchInstanceFrames({ instance, imageId: 'wadors:x' });

    await expect(prefetch.done).resolves.toBe(false);
    expect(dicomImageLoader.prefetchPart10Instance).not.toHaveBeenCalled();
  });
});
