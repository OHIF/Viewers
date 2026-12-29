import {
  DefaultVideoDataProvider,
  displaySetRegistry,
  metaData,
  utilities as csUtils,
} from '@cornerstonejs/core';
import {
  CommandsManager,
  CustomizationService,
  DicomMetadataStore,
  ServicesManager,
  UserAuthenticationService,
} from '@ohif/core';
import DisplaySetService from '@ohif/core/src/services/DisplaySetService/DisplaySetService';
import { createDicomWebApi } from '../../default/src/DicomWebDataSource/index';
import retrieveBulkData from '../../default/src/DicomWebDataSource/retrieveBulkData';
import { createDicomWebProxyApi } from '../../default/src/DicomWebProxyDataSource/index';
import { createDicomLocalApi } from '../../default/src/DicomLocalDataSource/index';
import { createDicomJSONApi } from '../../default/src/DicomJSONDataSource/index';
import { createMergeDataSourceApi } from '../../default/src/MergeDataSource/index';
import getSopClassHandlerModule from './getSopClassHandlerModule';

// The DICOMweb data source imports the image loader for its Part 10 prefetch,
// whose codec wasm entry points do not resolve under jest. No video path uses it.
jest.mock('@cornerstonejs/dicom-image-loader', () => ({
  __esModule: true,
  default: { prefetchPart10Instance: jest.fn() },
}));

/** The origin of the jsdom page: WADO roots on it are trusted for authorized fetches. */
const ORIGIN = window.location.origin;
const WADO_ROOT = `${ORIGIN}/dicomweb`;
const AUTHORIZATION = 'Bearer video-viewer';
const HANDLER_ID = '@ohif/extension-dicom-video.sopClassHandlerModule.dicom-video';
const VIDEO_ENDOSCOPIC_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.77.1.1.1';
const MPEG4_AVC_264_HIGH_PROFILE = '1.2.840.10008.1.2.4.102';

let uid = 0;

/** A video instance of its own study, as the DICOMweb data source gives it.
 * @param {{wadoRoot?: string, url?: string, imageId?: string, PixelData?: unknown}} [overrides]
 */
function videoInstance({ wadoRoot = WADO_ROOT, ...overrides } = {}) {
  uid += 1;
  const StudyInstanceUID = `1.2.826.0.1.3680043.${uid}`;
  const SeriesInstanceUID = `${StudyInstanceUID}.1`;
  const SOPInstanceUID = `${SeriesInstanceUID}.1`;
  return {
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID,
    SOPClassUID: VIDEO_ENDOSCOPIC_IMAGE_STORAGE,
    Modality: 'ES',
    SeriesNumber: 1,
    NumberOfFrames: 16,
    TransferSyntaxUID: MPEG4_AVC_264_HIGH_PROFILE,
    imageId: `wadors:${wadoRoot}/studies/${StudyInstanceUID}/series/${SeriesInstanceUID}/instances/${SOPInstanceUID}/frames/1`,
    ...overrides,
  };
}

/** A video of a local file, as the local file loader gives it. */
const localVideo = (index = 0) =>
  videoInstance({
    url: `dicomfile:${index}`,
    imageId: `dicomfile:${index}`,
    PixelData: [new ArrayBuffer(8)],
  });

const renderedUrlOf = (instance, wadoRoot = WADO_ROOT) =>
  `${wadoRoot}/studies/${instance.StudyInstanceUID}/series/${instance.SeriesInstanceUID}` +
  `/instances/${instance.SOPInstanceUID}/rendered`;

const imageUrlOf = imageId => metaData.get('imageUrlModule', imageId);

/** Settles with 'loaded' or with the error, so that a rejection is handled at once. */
const settle = promise =>
  promise.then(
    () => 'loaded',
    error => error
  );

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

async function until(condition) {
  for (let i = 0; i < 50 && !condition(); i++) {
    await flush();
  }
  expect(condition()).toBe(true);
}

// jsdom has neither object URLs nor fetch: a server whose requests wait for
// the test, and fail with an AbortError when their signal aborts, as fetch does.
const originalFetch = global.fetch;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
let requests;
let objectUrls;

beforeEach(() => {
  requests = [];
  objectUrls = { created: [], revoked: [] };
  global.fetch = (url, { headers = {}, signal = undefined } = {}) =>
    new Promise((resolve, reject) => {
      const request = { url: String(url), headers, signal };
      const abort = () => reject(new DOMException('The request was aborted.', 'AbortError'));
      requests.push(request);
      if (signal?.aborted) {
        abort();
        return;
      }
      signal?.addEventListener('abort', abort, { once: true });
      request.respond = ({ status = 200, body = 'stream', type = 'video/webm' } = {}) => {
        signal?.removeEventListener('abort', abort);
        resolve({
          ok: status >= 200 && status < 300,
          status,
          blob: async () => new Blob([body], { type }),
          json: async () => JSON.parse(body),
        });
      };
    });
  URL.createObjectURL = () => {
    const url = `blob:${ORIGIN}/object-${objectUrls.created.length + 1}`;
    objectUrls.created.push(url);
    return url;
  };
  URL.revokeObjectURL = url => {
    objectUrls.revoked.push(url);
  };
});

const viewers = [];

afterEach(() => {
  viewers.splice(0).forEach(displaySetService => displaySetService.onModeExit());
  displaySetRegistry.clear();
  csUtils.genericMetadataProvider.clear();
  global.fetch = originalFetch;
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
});

/** The services of a viewer; with `authorization`, the user's requests carry it. */
function createServices({ authorization = undefined } = {}) {
  const userAuthenticationService = new UserAuthenticationService();
  if (authorization) {
    userAuthenticationService.setServiceImplementation({
      getAuthorizationHeader: () => ({ Authorization: authorization }),
    });
  }
  const servicesManager = new ServicesManager(new CommandsManager());
  servicesManager.registerService(CustomizationService.REGISTRATION);
  servicesManager.services.userAuthenticationService = userAuthenticationService;
  return servicesManager;
}

/** A DisplaySetService session of a mode with the video handler, over `dataSources`. */
function startViewer(servicesManager, dataSources, active = Object.keys(dataSources)[0]) {
  const [handler] = getSopClassHandlerModule();
  const extensionManager = {
    getModuleEntry: id => (id === HANDLER_ID ? handler : undefined),
    getDataSources: name => (dataSources[name] ? [dataSources[name]] : undefined),
    getActiveDataSource: () => [dataSources[active]],
    getActiveDataSourceDefinition: () => ({ sourceName: active }),
  };
  const displaySetService = new DisplaySetService({ servicesManager });
  displaySetService.init(extensionManager, [HANDLER_ID]);
  viewers.push(displaySetService);
  return { displaySetService, handler, extensionManager };
}

function dicomWeb(servicesManager, config = {}) {
  const dataSource = createDicomWebApi(
    {
      name: 'dicomweb',
      wadoRoot: WADO_ROOT,
      qidoRoot: WADO_ROOT,
      singlepart: 'bulkdata,video',
      ...config,
    },
    servicesManager
  );
  dataSource.initialize({ params: {}, query: new URLSearchParams() });
  return dataSource;
}

/** What the Cornerstone video viewport plays when it mounts the display set. */
async function playedUrl(displaySetId) {
  const { imageId } = displaySetRegistry.get(displaySetId);
  csUtils.genericMetadataProvider.add(imageId, {
    type: 'imagePlaneModule',
    metadata: { rows: 48, columns: 64 },
  });
  const video = await new DefaultVideoDataProvider().load(displaySetId);
  return video.renderedUrl;
}

describe('a WADO-RS video (DICOMweb data source)', () => {
  it('registers the rendered URL of an open stream when it loads, with no request', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager),
    });
    const instance = videoInstance();

    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    const id = displaySet.displaySetInstanceUID;
    expect(displaySet.isLoaded).toBe(false);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();

    await expect(displaySetService.load(id)).resolves.toBe(displaySet);

    expect(displaySet.isLoaded).toBe(true);
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: renderedUrlOf(instance) });
    await expect(playedUrl(id)).resolves.toBe(renderedUrlOf(instance));
    expect(requests).toEqual([]);
    // Only the imageUrlModule of the image id is answered.
    expect(metaData.get('imagePlaneModule', instance.imageId)).toEqual({ rows: 48, columns: 64 });

    displaySetService.deleteDisplaySet(id);

    expect(displaySet.isLoaded).toBe(false);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
    expect(objectUrls).toEqual({ created: [], revoked: [] });
    // The metadata of the other modules stays.
    expect(metaData.get('imagePlaneModule', instance.imageId)).toEqual({ rows: 48, columns: 64 });
  });

  it('fetches an authorized stream once into an object URL that its release revokes', async () => {
    const servicesManager = createServices({ authorization: AUTHORIZATION });
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager),
    });
    const instance = videoInstance();

    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    const id = displaySet.displaySetInstanceUID;
    // No request for a video that no viewport shows yet.
    expect(requests).toEqual([]);

    const loading = displaySetService.load(id);
    await until(() => requests.length === 1);
    expect(requests[0]).toMatchObject({
      url: renderedUrlOf(instance),
      headers: { Authorization: AUTHORIZATION },
    });
    requests[0].respond();
    await expect(loading).resolves.toBe(displaySet);

    const [objectUrl] = objectUrls.created;
    expect(displaySet.isLoaded).toBe(true);
    await expect(playedUrl(id)).resolves.toBe(objectUrl);
    await displaySetService.load(id);
    expect(requests).toHaveLength(1);

    displaySetService.deleteDisplaySet(id);

    expect(objectUrls.revoked).toEqual([objectUrl]);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
    expect(displaySet.isLoaded).toBe(false);
  });

  it('stops the authorized fetch of a caller that gives up, and fetches again for the next one', async () => {
    const servicesManager = createServices({ authorization: AUTHORIZATION });
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager),
    });
    const instance = videoInstance();
    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    const id = displaySet.displaySetInstanceUID;

    const controller = new AbortController();
    const first = settle(displaySetService.load(id, { signal: controller.signal }));
    await until(() => requests.length === 1);
    controller.abort();

    expect(await first).toMatchObject({ name: 'AbortError' });
    expect(requests[0].signal.aborted).toBe(true);
    expect(displaySet.isLoaded).toBe(false);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
    expect(objectUrls.created).toEqual([]);

    const second = displaySetService.load(id);
    await until(() => requests.length === 2);
    requests[1].respond();
    await expect(second).resolves.toBe(displaySet);
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: objectUrls.created[0] });
  });

  it('stops the fetch that runs when the display set is removed, and registers nothing', async () => {
    const servicesManager = createServices({ authorization: AUTHORIZATION });
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager),
    });
    const instance = videoInstance();
    const [displaySet] = displaySetService.makeDisplaySets([instance]);

    const loading = settle(displaySetService.load(displaySet.displaySetInstanceUID));
    await until(() => requests.length === 1);
    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);

    expect(await loading).toMatchObject({ name: 'AbortError' });
    expect(requests[0].signal.aborted).toBe(true);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
    expect(objectUrls.created).toEqual([]);
  });

  it('registers nothing for a refused stream, and asks again on the next load', async () => {
    const servicesManager = createServices({ authorization: AUTHORIZATION });
    const handleUnauthenticated = jest.fn();
    servicesManager.services.userAuthenticationService.setServiceImplementation({
      handleUnauthenticated,
    });
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager),
    });
    const instance = videoInstance();
    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    const id = displaySet.displaySetInstanceUID;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const first = settle(displaySetService.load(id));
    await until(() => requests.length === 1);
    requests[0].respond({ status: 401 });

    expect(await first).toMatchObject({
      message: expect.stringContaining('could not be retrieved'),
    });
    expect(handleUnauthenticated).toHaveBeenCalledTimes(1);
    expect(displaySet.isLoaded).toBe(false);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();

    const second = displaySetService.load(id);
    await until(() => requests.length === 2);
    requests[1].respond();
    await expect(second).resolves.toBe(displaySet);
    expect(displaySet.isLoaded).toBe(true);
    warn.mockRestore();
  });

  it('keeps multipart bytes across a remount and releases each object URL', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      // The server sends the video multipart: the data source fetches the bulkdata.
      dicomweb: dicomWeb(servicesManager, { singlepart: 'bulkdata' }),
    });
    /** @type {(bytes: ArrayBuffer) => void} */
    let send;
    const client = {
      retrieveBulkData: jest.fn(
        () =>
          new Promise(resolve => {
            send = resolve;
          })
      ),
    };
    const PixelData = { BulkDataURI: `${WADO_ROOT}/bulkdata/video` };
    // As the DICOMweb data source binds it to a value with a BulkDataURI.
    PixelData.retrieveBulkData = options => retrieveBulkData.call(client, PixelData, options);
    const instance = videoInstance({ PixelData });
    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    const id = displaySet.displaySetInstanceUID;
    expect(client.retrieveBulkData).not.toHaveBeenCalled();

    const loading = displaySetService.load(id);
    await until(() => client.retrieveBulkData.mock.calls.length === 1);
    send(new ArrayBuffer(8));
    await expect(loading).resolves.toBe(displaySet);

    const [objectUrl] = objectUrls.created;
    expect(PixelData).not.toHaveProperty('DirectRetrieveURL');
    await expect(playedUrl(id)).resolves.toBe(objectUrl);

    // A mode that keeps its display sets adds them back after the session ends.
    displaySetService.onModeExit();
    expect(objectUrls.revoked).toEqual([objectUrl]);
    displaySetService.addDisplaySets(displaySet);
    await displaySetService.load(id);

    expect(client.retrieveBulkData).toHaveBeenCalledTimes(1);
    const next = objectUrls.created[1];
    expect(next).toBeDefined();
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: next });
    displaySetService.deleteDisplaySet(id);
    expect(objectUrls.revoked).toEqual([objectUrl, next]);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
  });

  it('joins the pending multipart download on a quick reopen and releases just the live result', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager, { singlepart: 'bulkdata' }),
    });
    /** @type {(bytes: ArrayBuffer) => void} */
    let send;
    const bytes = new Promise(resolve => {
      send = resolve;
    });
    const PixelData = {
      BulkDataURI: WADO_ROOT + '/bulkdata/video',
      retrieveBulkData: jest.fn(() => bytes),
    };
    const instance = videoInstance({ PixelData });
    const [row] = displaySetService.makeDisplaySets([instance]);
    const id = row.displaySetInstanceUID;
    const first = settle(displaySetService.load(id));
    await until(() => PixelData.retrieveBulkData.mock.calls.length === 1);
    displaySetService.deleteDisplaySet(id);
    expect(await first).toMatchObject({ name: 'AbortError' });
    displaySetService.addDisplaySets(row);
    const next = displaySetService.load(id);
    send(new ArrayBuffer(64));
    await next;
    expect(PixelData.retrieveBulkData).toHaveBeenCalledTimes(1);
    expect(objectUrls.created).toHaveLength(1);
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: objectUrls.created[0] });
    displaySetService.deleteDisplaySet(id);
    expect(objectUrls.revoked).toEqual(objectUrls.created);
  });

  it('releases the object URL it created for inline video', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager, { singlepart: 'bulkdata' }),
    });
    const PixelData = { InlineBinary: btoa('stream') };
    const instance = videoInstance({ PixelData });
    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    expect(objectUrls.created).toEqual([]);

    await displaySetService.load(displaySet.displaySetInstanceUID);

    expect(objectUrls.created).toHaveLength(1);
    expect(PixelData).not.toHaveProperty('DirectRetrieveURL');
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: objectUrls.created[0] });
    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);
    expect(objectUrls.revoked).toEqual(objectUrls.created);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
  });

  it('releases every video at the end of the session', async () => {
    const servicesManager = createServices({ authorization: AUTHORIZATION });
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager),
    });
    const instances = [videoInstance(), videoInstance()];
    const displaySets = displaySetService.makeDisplaySets(instances);

    const loads = displaySets.map(({ displaySetInstanceUID }) =>
      displaySetService.load(displaySetInstanceUID)
    );
    await until(() => requests.length === 2);
    requests.forEach(request => request.respond());
    await Promise.all(loads);
    expect(objectUrls.created).toHaveLength(2);

    displaySetService.onModeExit();

    expect([...objectUrls.revoked].sort()).toEqual([...objectUrls.created].sort());
    instances.forEach(instance => expect(imageUrlOf(instance.imageId)).toBeUndefined());
    displaySets.forEach(displaySet => expect(displaySet.isLoaded).toBe(false));
  });

  it('stops a load that runs outside the service when the display set is released', async () => {
    const servicesManager = createServices({ authorization: AUTHORIZATION });
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager),
    });
    const instance = videoInstance();
    const [displaySet] = displaySetService.makeDisplaySets([instance]);

    const loading = settle(displaySet.load());
    await until(() => requests.length === 1);
    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);
    requests[0].respond();

    expect(await loading).toMatchObject({ name: 'AbortError' });
    expect(requests[0].signal.aborted).toBe(true);
    expect(objectUrls.created).toEqual([]);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
  });

  it('asks the data source that the display set came from, not the active one', async () => {
    const secondRoot = `${ORIGIN}/second/dicomweb`;
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager),
      second: dicomWeb(servicesManager, {
        name: 'second',
        wadoRoot: secondRoot,
        qidoRoot: secondRoot,
      }),
    });
    const instance = videoInstance({ wadoRoot: secondRoot });
    const [displaySet] = displaySetService.makeDisplaySets([instance], {
      dataSourceName: 'second',
    });

    await displaySetService.load(displaySet.displaySetInstanceUID);

    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: renderedUrlOf(instance, secondRoot) });
  });

  it('takes the thumbnail from the same named source as the stream', async () => {
    const active = jest.fn();
    const named = jest.fn();
    const { displaySetService } = startViewer(createServices(), {
      active: { retrieve: { getGetThumbnailSrc: active } },
      remote: {
        retrieve: {
          getGetThumbnailSrc: named,
          renderedURL: () => ({ url: 'https://remote/video' }),
        },
      },
    });
    const instance = videoInstance();
    const [row] = displaySetService.makeDisplaySets([instance], { dataSourceName: 'remote' });
    await displaySetService.load(row.displaySetInstanceUID);
    expect(named).toHaveBeenCalledWith(instance);
    expect(active).not.toHaveBeenCalled();
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: 'https://remote/video' });
  });

  it('does not ask an unrelated active source about an unavailable video source', async () => {
    const active = jest.fn(() => ({ url: 'https://other/video' }));
    const { displaySetService } = startViewer(createServices(), {
      other: { retrieve: { renderedURL: active } },
    });
    const [row] = displaySetService.makeDisplaySets([videoInstance()], {
      dataSourceName: 'unavailable',
    });
    await expect(displaySetService.load(row.displaySetInstanceUID)).rejects.toThrow();
    expect(active).not.toHaveBeenCalled();
  });

  it('answers only for the image ids of its display sets, and leaves what other providers registered', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager),
    });
    const other = videoInstance();
    const instance = videoInstance();
    const otherUrl = { rendered: `${ORIGIN}/other.mp4` };
    const earlierUrl = { rendered: `${ORIGIN}/earlier.mp4` };
    csUtils.genericMetadataProvider.add(other.imageId, {
      type: 'imageUrlModule',
      metadata: otherUrl,
    });
    csUtils.genericMetadataProvider.add(instance.imageId, {
      type: 'imageUrlModule',
      metadata: earlierUrl,
    });
    const [displaySet] = displaySetService.makeDisplaySets([instance]);

    await displaySetService.load(displaySet.displaySetInstanceUID);
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: renderedUrlOf(instance) });
    expect(imageUrlOf(other.imageId)).toEqual(otherUrl);

    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);

    expect(imageUrlOf(instance.imageId)).toEqual(earlierUrl);
    expect(imageUrlOf(other.imageId)).toEqual(otherUrl);
  });

  it('fails a load while a provider above it answers imageUrlModule for the image id', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      dicomweb: dicomWeb(servicesManager),
    });
    const instance = videoInstance();
    const shadowUrl = { rendered: `${ORIGIN}/shadow.mp4` };
    const shadow = (type, imageId) =>
      type === 'imageUrlModule' && imageId === instance.imageId ? shadowUrl : undefined;
    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    const id = displaySet.displaySetInstanceUID;

    try {
      metaData.addProvider(shadow, 20000);
      await expect(displaySetService.load(id)).rejects.toThrow('Another metadata provider');
      expect(displaySet.isLoaded).toBe(false);

      metaData.removeProvider(shadow);
      await expect(displaySetService.load(id)).resolves.toBe(displaySet);
      expect(displaySet.isLoaded).toBe(true);

      metaData.addProvider(shadow, 20000);
      expect(displaySet.isLoaded).toBe(false);
      await expect(displaySetService.load(id)).rejects.toThrow('Another metadata provider');
    } finally {
      metaData.removeProvider(shadow);
    }
  });
});

describe('a video of a DICOMweb proxy data source', () => {
  it('fetches the authorized stream from the server that the proxy configuration names', async () => {
    const proxiedRoot = `${ORIGIN}/proxied/dicomweb`;
    const servicesManager = createServices({ authorization: AUTHORIZATION });
    const proxy = createDicomWebProxyApi({ name: 'dicomwebproxy' }, servicesManager);
    const initializing = proxy.initialize({
      params: {},
      query: new URLSearchParams({ url: `${ORIGIN}/proxy-configuration.json` }),
    });
    await until(() => requests.length === 1);
    requests[0].respond({
      type: 'application/json',
      body: JSON.stringify({
        servers: {
          dicomWeb: [
            { name: 'proxied', wadoRoot: proxiedRoot, qidoRoot: proxiedRoot, singlepart: 'video' },
          ],
        },
      }),
    });
    await initializing;
    const { displaySetService } = startViewer(servicesManager, { dicomwebproxy: proxy });
    const instance = videoInstance({ wadoRoot: proxiedRoot });
    const [displaySet] = displaySetService.makeDisplaySets([instance]);

    const loading = displaySetService.load(displaySet.displaySetInstanceUID);
    await until(() => requests.length === 2);
    expect(requests[1]).toMatchObject({
      url: renderedUrlOf(instance, proxiedRoot),
      headers: { Authorization: AUTHORIZATION },
    });
    requests[1].respond();
    await loading;

    const [objectUrl] = objectUrls.created;
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: objectUrl });
    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);
    expect(objectUrls.revoked).toEqual([objectUrl]);
  });
});

describe('a video of local files (dicomlocal data source)', () => {
  it('plays an object URL of the file bytes, and revokes it with the display set', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      dicomlocal: createDicomLocalApi({ name: 'dicomlocal' }),
    });
    const instance = localVideo();
    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    expect(objectUrls.created).toEqual([]);

    await displaySetService.load(displaySet.displaySetInstanceUID);

    const [objectUrl] = objectUrls.created;
    expect(objectUrls.created).toHaveLength(1);
    await expect(playedUrl(displaySet.displaySetInstanceUID)).resolves.toBe(objectUrl);
    expect(requests).toEqual([]);

    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);

    expect(objectUrls.revoked).toEqual([objectUrl]);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
  });

  it('revokes the URL of a display set that another replaces under its id, and not the new one', async () => {
    const servicesManager = createServices();
    const { displaySetService, handler, extensionManager } = startViewer(servicesManager, {
      dicomlocal: createDicomLocalApi({ name: 'dicomlocal' }),
    });
    const instance = localVideo(1);
    const [first] = displaySetService.makeDisplaySets([instance]);
    await displaySetService.load(first.displaySetInstanceUID);
    const [firstUrl] = objectUrls.created;
    const second = {
      StudyInstanceUID: instance.StudyInstanceUID,
      displaySetInstanceUID: first.displaySetInstanceUID,
      instances: [instance],
    };
    handler.extendDisplaySet(second, { extensionManager });

    displaySetService.addDisplaySets(second);
    await displaySetService.load(second.displaySetInstanceUID);

    const [, secondUrl] = objectUrls.created;
    expect(objectUrls.revoked).toEqual([firstUrl]);
    expect(first.isLoaded).toBe(false);
    expect(second.isLoaded).toBe(true);
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: secondUrl });
  });

  it('keeps the URL of another display set of the same instance when one is released', async () => {
    const servicesManager = createServices();
    const { displaySetService, handler, extensionManager } = startViewer(servicesManager, {
      dicomlocal: createDicomLocalApi({ name: 'dicomlocal' }),
    });
    const instance = localVideo(5);
    const [first] = displaySetService.makeDisplaySets([instance]);
    const second = {
      StudyInstanceUID: instance.StudyInstanceUID,
      displaySetInstanceUID: 'second-video',
      instances: [instance],
    };
    handler.extendDisplaySet(second, { extensionManager });
    displaySetService.addDisplaySets(second);
    await displaySetService.load(first.displaySetInstanceUID);
    await displaySetService.load(second.displaySetInstanceUID);
    const [firstUrl, secondUrl] = objectUrls.created;

    // The newer registration answers for the image id.
    expect(first.isLoaded).toBe(false);
    expect(second.isLoaded).toBe(true);
    // A load answers again with the URL that the display set has.
    await displaySetService.load(first.displaySetInstanceUID);
    expect(objectUrls.created).toHaveLength(2);
    expect(first.isLoaded).toBe(true);

    displaySetService.deleteDisplaySet(second.displaySetInstanceUID);

    expect(objectUrls.revoked).toEqual([secondUrl]);
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: firstUrl });
    expect(first.isLoaded).toBe(true);
  });

  it('keeps one object URL when two loads run at once outside the service, and revokes the other', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      dicomlocal: createDicomLocalApi({ name: 'dicomlocal' }),
    });
    const instance = localVideo(6);
    const [displaySet] = displaySetService.makeDisplaySets([instance]);

    await Promise.all([displaySet.load(), displaySet.load()]);

    const [kept, extra] = objectUrls.created;
    expect(objectUrls.revoked).toEqual([extra]);
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: kept });
  });

  it('loads a new object URL for a display set that is added back after its release', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      dicomlocal: createDicomLocalApi({ name: 'dicomlocal' }),
    });
    const instance = localVideo(2);
    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    await displaySetService.load(displaySet.displaySetInstanceUID);
    const [firstUrl] = objectUrls.created;

    displaySetService.onModeExit();
    displaySetService.addDisplaySets(displaySet);

    expect(objectUrls.revoked).toEqual([firstUrl]);
    expect(displaySet.isLoaded).toBe(false);
    await displaySetService.load(displaySet.displaySetInstanceUID);
    const [, secondUrl] = objectUrls.created;
    await expect(playedUrl(displaySet.displaySetInstanceUID)).resolves.toBe(secondUrl);

    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);
    expect(objectUrls.revoked).toEqual([firstUrl, secondUrl]);
  });
});

describe('a video whose data source is a MergeDataSource', () => {
  /**
   * A viewer whose active data source is the merge of `sources`. The first one
   * is the default data source of the merge.
   */
  const startMerged = (servicesManager, sources) => {
    const dataSources = { ...sources };
    const dataSourceNames = Object.keys(sources);
    const started = startViewer(servicesManager, dataSources, 'merge');
    dataSources.merge = createMergeDataSourceApi(
      { seriesMerge: { dataSourceNames, defaultDataSourceName: dataSourceNames[0] } },
      servicesManager,
      started.extensionManager
    );
    return started;
  };

  it('plays a local video with the object URL and revoke that the local data source gives', async () => {
    const { displaySetService } = startMerged(createServices(), {
      dicomlocal: createDicomLocalApi({ name: 'dicomlocal' }),
    });
    const instance = localVideo(3);

    // The local data source has no thumbnail getter, so the display set gets none.
    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    expect(displaySet.dataSourceName).toBe('merge');
    expect(displaySet.getThumbnailSrc).toBeUndefined();

    await displaySetService.load(displaySet.displaySetInstanceUID);
    const [objectUrl] = objectUrls.created;
    await expect(playedUrl(displaySet.displaySetInstanceUID)).resolves.toBe(objectUrl);
    expect(requests).toEqual([]);

    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);
    expect(objectUrls.revoked).toEqual([objectUrl]);
  });

  it('plays the url of a DICOM JSON video, and never revokes it', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startMerged(servicesManager, {
      dicomjson: createDicomJSONApi({ name: 'dicomjson' }, servicesManager),
    });
    const url = 'https://media.example.com/merged.mp4';
    const instance = videoInstance({ url });

    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    expect(displaySet.getThumbnailSrc).toBeUndefined();
    await displaySetService.load(displaySet.displaySetInstanceUID);

    await expect(playedUrl(displaySet.displaySetInstanceUID)).resolves.toBe(url);
    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);
    expect(objectUrls).toEqual({ created: [], revoked: [] });
    expect(requests).toEqual([]);
  });

  it('takes the stream and the thumbnail from the data source of the series, and asks no other one', async () => {
    const secondRoot = `${ORIGIN}/second/dicomweb`;
    const servicesManager = createServices({ authorization: AUTHORIZATION });
    const thumbnailRendering = 'thumbnailDirect';
    const first = dicomWeb(servicesManager, { thumbnailRendering });
    const second = dicomWeb(servicesManager, {
      name: 'second',
      wadoRoot: secondRoot,
      qidoRoot: secondRoot,
      thumbnailRendering,
    });
    const askedFirst = ['getGetThumbnailSrc', 'directURL', 'renderedURL'].map(method =>
      jest.spyOn(first.retrieve, method)
    );
    // `first` is the default data source of the merge.
    const { displaySetService } = startMerged(servicesManager, { dicomweb: first, second });
    const instance = videoInstance({ wadoRoot: secondRoot });
    const { StudyInstanceUID, SeriesInstanceUID } = instance;
    // The merge records the data source of a series when it retrieves its metadata.
    DicomMetadataStore.addSeriesMetadata([
      { StudyInstanceUID, SeriesInstanceUID, dataSourceName: 'second' },
    ]);

    const [displaySet] = displaySetService.makeDisplaySets([instance], { dataSourceName: 'merge' });
    expect(displaySet.getThumbnailSrc({ getImageSrc: jest.fn() })).toMatch(
      `${secondRoot}/studies/${StudyInstanceUID}/series/${SeriesInstanceUID}/`
    );
    const loading = displaySetService.load(displaySet.displaySetInstanceUID);
    await until(() => requests.length === 1);
    requests[0].respond();
    await loading;

    expect(requests).toMatchObject([
      { url: renderedUrlOf(instance, secondRoot), headers: { Authorization: AUTHORIZATION } },
    ]);
    askedFirst.forEach(method => expect(method).not.toHaveBeenCalled());
    const [objectUrl] = objectUrls.created;
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: objectUrl });
    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);
    expect(objectUrls.revoked).toEqual([objectUrl]);
  });

  it('revokes the object URL of an answer that comes after its caller gave up', async () => {
    const { displaySetService } = startMerged(createServices(), {
      dicomlocal: createDicomLocalApi({ name: 'dicomlocal' }),
    });
    const instance = localVideo(4);
    const [displaySet] = displaySetService.makeDisplaySets([instance]);
    const controller = new AbortController();

    const loading = settle(
      displaySetService.load(displaySet.displaySetInstanceUID, { signal: controller.signal })
    );
    controller.abort();

    expect(await loading).toMatchObject({ name: 'AbortError' });
    await flush();
    expect(objectUrls.created).toHaveLength(1);
    expect(objectUrls.revoked).toEqual(objectUrls.created);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
  });
});

describe('a video of a DICOM JSON data source', () => {
  it('plays the url that the JSON gives the instance, and never revokes it', async () => {
    const servicesManager = createServices();
    const dataSource = createDicomJSONApi({ name: 'dicomjson' }, servicesManager);
    const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = videoInstance();
    const mediaUrl = 'https://media.example.com/endoscopy.mp4';
    const initializing = dataSource.initialize({ url: `${ORIGIN}/${StudyInstanceUID}.json` });
    await until(() => requests.length === 1);
    requests[0].respond({
      type: 'application/json',
      body: JSON.stringify({
        studies: [
          {
            StudyInstanceUID,
            series: [
              {
                SeriesInstanceUID,
                Modality: 'ES',
                SeriesNumber: 1,
                instances: [
                  {
                    url: mediaUrl,
                    metadata: {
                      StudyInstanceUID,
                      SeriesInstanceUID,
                      SOPInstanceUID,
                      SOPClassUID: VIDEO_ENDOSCOPIC_IMAGE_STORAGE,
                      Modality: 'ES',
                      NumberOfFrames: 16,
                      TransferSyntaxUID: MPEG4_AVC_264_HIGH_PROFILE,
                    },
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    await initializing;
    await dataSource.retrieve.series.metadata({ StudyInstanceUID, filters: {} });
    const { instances } = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID);
    const { displaySetService } = startViewer(servicesManager, { dicomjson: dataSource });
    const [displaySet] = displaySetService.makeDisplaySets(instances);

    await displaySetService.load(displaySet.displaySetInstanceUID);

    await expect(playedUrl(displaySet.displaySetInstanceUID)).resolves.toBe(mediaUrl);
    expect(requests).toHaveLength(1);
    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);
    expect(objectUrls.revoked).toEqual([]);
    expect(imageUrlOf(instances[0].imageId)).toBeUndefined();
  });

  it('never revokes an object URL that the instance names as its url', async () => {
    const servicesManager = createServices();
    const { displaySetService } = startViewer(servicesManager, {
      dicomjson: createDicomJSONApi({ name: 'dicomjson' }, servicesManager),
    });
    const url = `blob:${ORIGIN}/owned-by-the-application`;
    const instance = videoInstance({ url });
    const [displaySet] = displaySetService.makeDisplaySets([instance]);

    await displaySetService.load(displaySet.displaySetInstanceUID);
    expect(imageUrlOf(instance.imageId)).toEqual({ rendered: url });
    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);

    expect(objectUrls.revoked).toEqual([]);
  });
});

describe('a data source whose renderedURL does not stop on its signal', () => {
  it('leaves a borrowed object URL to its data source', async () => {
    const url = 'blob:cached-by-the-provider';
    const { displaySetService } = startViewer(createServices(), {
      custom: { retrieve: { renderedURL: () => ({ url }) } },
    });
    const [row] = displaySetService.makeDisplaySets([videoInstance()]);
    await displaySetService.load(row.displaySetInstanceUID);
    displaySetService.deleteDisplaySet(row.displaySetInstanceUID);
    expect(objectUrls.revoked).toEqual([]);
  });
  it('revokes the object URL that comes after the load ended, and registers nothing', async () => {
    const servicesManager = createServices();
    /** @type {(response: {url: string, revoke: () => void}) => void} */
    let answer;
    const renderedURL = jest.fn(
      () =>
        new Promise(resolve => {
          answer = resolve;
        })
    );
    const { displaySetService } = startViewer(servicesManager, {
      custom: { retrieve: { renderedURL } },
    });
    const instance = videoInstance();
    const [displaySet] = displaySetService.makeDisplaySets([instance]);

    const loading = settle(displaySetService.load(displaySet.displaySetInstanceUID));
    expect(renderedURL).toHaveBeenCalledWith(
      { instance, singlepart: 'video', tag: 'PixelData', url: undefined },
      { signal: expect.objectContaining({ aborted: false }) }
    );
    displaySetService.deleteDisplaySet(displaySet.displaySetInstanceUID);
    expect(await loading).toMatchObject({ name: 'AbortError' });

    const revoke = jest.fn();
    answer({ url: `blob:${ORIGIN}/late`, revoke });
    await flush();

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
    expect(renderedURL).toHaveBeenCalledTimes(1);
  });
});
