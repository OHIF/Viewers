/** @jest-environment node */
// jsdom has no structuredClone, which detaches the buffer as the viewer does.
import { DicomMetadataStore } from '@ohif/core';
import getDicomWebClient from './dicomWebClient';

jest.mock('@ohif/core', () => ({
  errorHandler: { getHTTPErrorHandler: jest.fn() },
  DicomMetadataStore: { getInstance: jest.fn() },
  ohifLog: { getLogger: () => ({ debug: jest.fn() }) },
}));
jest.mock('@ohif/extension-default', () => ({ StaticWadoClient: class {} }));

it('returns a local frame again after the viewer transfers it to a worker', async () => {
  (globalThis as any).window = {
    config: { dataSources: [{ sourceName: 'dicomlocal', configuration: {} }] },
  };
  (DicomMetadataStore.getInstance as jest.Mock).mockReturnValue({
    PixelData: [new Uint8Array([1, 2, 3]).buffer],
  });
  const client = getDicomWebClient({
    extensionManager: { activeDataSourceName: 'dicomlocal' },
    servicesManager: {
      services: { userAuthenticationService: { getAuthorizationHeader: jest.fn() } },
    },
  } as any);
  const request = {
    studyInstanceUID: '1',
    seriesInstanceUID: '2',
    sopInstanceUID: '3',
    frameNumbers: [1],
  };

  const [first] = await client.retrieveInstanceFrames(request);
  structuredClone(first, { transfer: [first] });
  expect(first.byteLength).toBe(0);
  const [second] = await client.retrieveInstanceFrames(request);

  expect(second).not.toBe(first);
  expect([...new Uint8Array(second)]).toEqual([1, 2, 3]);
});
