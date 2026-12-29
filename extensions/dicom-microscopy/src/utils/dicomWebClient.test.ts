import { MessageChannel } from 'node:worker_threads';
import { DicomMetadataStore } from '@ohif/core';
import getMicroscopySource from './dicomWebClient';

jest.mock('@ohif/core', () => ({
  // From its own file: the index of the package loads Cornerstone3D and vtk.js too.
  getDisplaySetDataSource: jest.requireActual(
    '@ohif/core/src/services/DisplaySetService/getDisplaySetDataSource'
  ).getDisplaySetDataSource,
  errorHandler: { getHTTPErrorHandler: jest.fn() },
  DicomMetadataStore: { getInstance: jest.fn() },
  ohifLog: { getLogger: () => ({ debug: jest.fn() }) },
}));
jest.mock('@ohif/extension-default', () => ({ StaticWadoClient: class {} }));

const extensionManager = {
  activeDataSourceName: 'merged',
  getActiveDataSource: jest.fn(() => [{ getConfig: () => ({ wadoRoot: 'https://other' }) }]),
  getDataSources: jest.fn((name: string) =>
    name === 'removed'
      ? []
      : [
          {
            getConfig: () =>
              name === 'dicomlocal'
                ? {}
                : { wadoRoot: 'https://slides', staticWado: true, singlepart: 'image' },
          },
        ]
  ),
};
const auth = jest.fn(() => ({ Authorization: 'Bearer slides' }));
function open(dataSourceName?: string) {
  return getMicroscopySource({
    displaySet: { dataSourceName },
    extensionManager,
    servicesManager: { services: { userAuthenticationService: { getAuthorizationHeader: auth } } },
  } as any);
}
beforeEach(() => {
  jest.clearAllMocks();
});

it('uses the same source for slide metadata and tile requests in a merged study', () => {
  const { client, config } = open('slides');
  expect(client.wadoURL).toBe('https://slides');
  expect(config).toMatchObject({ wadoRoot: 'https://slides', staticWado: true });
  expect(extensionManager.getActiveDataSource).not.toHaveBeenCalled();
});

it('does not send credentials to the active source if the slide owner is missing', () => {
  expect(() => open('removed')).toThrow(/removed/);
  expect(extensionManager.getActiveDataSource).not.toHaveBeenCalled();
  expect(auth).not.toHaveBeenCalled();
});

it('does not treat a remote source without a WADO endpoint as a local file', () => {
  extensionManager.getDataSources.mockReturnValueOnce([{ getConfig: () => ({}) }]);
  expect(() => open('unconfigured')).toThrow(/WADO endpoint/);
  expect(auth).not.toHaveBeenCalled();
});

it('keeps the active data source for a slide without a source name', () => {
  expect(open().client.wadoURL).toBe('https://other');
});

it('returns a local frame again after the viewer transfers it to a worker', async () => {
  (DicomMetadataStore.getInstance as jest.Mock).mockReturnValue({
    PixelData: [new Uint8Array([1, 2, 3]).buffer],
  });
  const { client } = open('dicomlocal');
  expect(auth).not.toHaveBeenCalled();
  const request = {
    studyInstanceUID: '1',
    seriesInstanceUID: '2',
    sopInstanceUID: '3',
    frameNumbers: [1],
  };

  const [first] = await client.retrieveInstanceFrames(request);
  const { port1, port2 } = new MessageChannel();
  try {
    port1.postMessage(first, [first]);
  } finally {
    port1.close();
    port2.close();
  }
  expect(first.byteLength).toBe(0);
  const [second] = await client.retrieveInstanceFrames(request);

  expect(second).not.toBe(first);
  expect([...new Uint8Array(second)]).toEqual([1, 2, 3]);
});
