/**
 * A study whose series come from three data sources of one merge: a DICOMweb
 * server, files that the user opened (dicomlocal) and a DICOM JSON manifest
 * (dicomjson). The viewer opens it the way a mode route does: the merge is the
 * active data source, it initializes, gives the study UIDs, and
 * `defaultRouteInit` makes the display sets when the instances arrive. The study
 * browser asks for a study with `requestDisplaySetCreationForStudy`.
 *
 * Real: ExtensionManager, the default data sources module, DicomMetadataStore,
 * DisplaySetService with the default split rules and image factory, the app's
 * `defaultRouteInit`, the app's local file loader and the study browser request.
 * Stand-ins: the DICOMweb server (XMLHttpRequest), the JSON server (fetch), and
 * the image loader package (its real `wadouri` file manager and file reader,
 * without the codecs).
 */
import dcmjs from 'dcmjs';
import { displaySetRegistry } from '@cornerstonejs/core';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import {
  CommandsManager,
  CustomizationService,
  DicomMetadataStore,
  ExtensionManager,
  HotkeysManager,
  ServiceProvidersManager,
  ServicesManager,
  UserAuthenticationService,
  derivedDisplaySets,
  getDisplaySetDataSource,
  type Types,
} from '@ohif/core';
import DisplaySetService from '@ohif/core/src/services/DisplaySetService/DisplaySetService';
import { defaultRouteInit } from '../../../../platform/app/src/routes/Mode/defaultRouteInit';
import filesToStudies from '../../../../platform/app/src/routes/Local/filesToStudies';
import { endDataSourceSession } from '../dataSourceSession';
import getDataSourcesModule from '../getDataSourcesModule';
import getSopClassHandlerModule from '../getSopClassHandlerModule';
import getMetadataDisplaySetCustomization from '../customizations/metadataDisplaySetCustomization';
import requestDisplaySetCreationForStudy from '../Panels/requestDisplaySetCreationForStudy';
import { deleteStudyMetadataPromise } from '../DicomWebDataSource/retrieveStudyMetadata';
import { datasetToDicomBlob } from '../utils/dicomWriter';

// The package entry imports the codecs, which jest cannot load. The file
// manager, the file reader and the image id parser are the real ones.
jest.mock('@cornerstonejs/dicom-image-loader', () => {
  const wadouri = {
    fileManager: jest.requireActual(
      '@cornerstonejs/dicom-image-loader/imageLoader/wadouri/fileManager.js'
    ).default,
    loadFileRequest: jest.requireActual(
      '@cornerstonejs/dicom-image-loader/imageLoader/wadouri/loadFileRequest.js'
    ).default,
    parseImageId: jest.requireActual(
      '@cornerstonejs/dicom-image-loader/imageLoader/wadouri/parseImageId.js'
    ).default,
  };
  return { __esModule: true, default: { wadouri, prefetchPart10Instance: jest.fn() }, wadouri };
});

type Row = Types.DisplaySet & { imageIds?: string[]; getThumbnailSrc?: unknown };

const { denaturalizeDataset } = dcmjs.data.DicomMetaDictionary;
const ORIGIN = window.location.origin;
const WADO_ROOT = `${ORIGIN}/pacs/dicom-web`;
const MEDIA = 'https://media.example.com/manifest-files';
const CT_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.2';
const IMAGE_HANDLER = '@ohif/extension-default.sopClassHandlerModule.image';

let uid = 0;

/**
 * The UIDs of a new study: R on the server, L in a local file, J in the manifest,
 * and D on the server and in the manifest.
 */
function newStudy() {
  uid += 1;
  const StudyInstanceUID = `1.2.826.0.1.3680043.10.${uid}`;
  return {
    StudyInstanceUID,
    remote: `${StudyInstanceUID}.1`,
    local: `${StudyInstanceUID}.2`,
    json: `${StudyInstanceUID}.3`,
    shared: `${StudyInstanceUID}.4`,
  };
}

/** A CT instance; `frames` above one makes it a multiframe instance. */
function ct(StudyInstanceUID: string, SeriesInstanceUID: string, frames = 1, seriesNumber = 1) {
  return {
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID: `${SeriesInstanceUID}.1`,
    SOPClassUID: CT_IMAGE_STORAGE,
    Modality: 'CT',
    PatientID: 'MERGE-PATIENT',
    SeriesNumber: seriesNumber,
    SeriesDescription: `series ${seriesNumber}`,
    InstanceNumber: 1,
    Rows: 2,
    Columns: 2,
    PixelSpacing: [1, 1],
    SliceThickness: 1,
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    ImagePositionPatient: [0, 0, 0],
    FrameOfReferenceUID: `${StudyInstanceUID}.99`,
    ...(frames > 1 ? { NumberOfFrames: frames } : {}),
  };
}

type Instance = ReturnType<typeof ct>;

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

async function until(condition: () => boolean) {
  for (let i = 0; i < 100 && !condition(); i++) {
    await flush();
  }
  expect(condition()).toBe(true);
}

// The DICOMweb server: QIDO-RS and WADO-RS metadata of the studies in `pacs`.
let pacs: Record<string, Instance[]>;
let xhrRequests: string[];

class PacsRequest {
  readyState = 0;
  status = 0;
  response: unknown = null;
  responseType = '';
  onreadystatechange?: () => void;
  private url = '';
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  getResponseHeader(name: string) {
    return /content-type/i.test(name) ? 'application/dicom+json' : null;
  }
  send() {
    xhrRequests.push(this.url);
    const path = this.url.startsWith(WADO_ROOT) ? this.url.slice(WADO_ROOT.length) : '';
    const [, study, series] =
      /^\/studies\/([^/?]+)\/series(?:\/([^/?]+)\/metadata)?(?:\?|$)/.exec(path) ?? [];
    const instances = (pacs[study] ?? []).filter(
      instance => !series || instance.SeriesInstanceUID === series
    );
    const body = series
      ? instances.map(instance => denaturalizeDataset(instance))
      : instances.map(({ StudyInstanceUID, SeriesInstanceUID, Modality, SeriesNumber }) =>
          denaturalizeDataset({ StudyInstanceUID, SeriesInstanceUID, Modality, SeriesNumber })
        );
    setTimeout(() => {
      this.readyState = 4;
      this.status = body.length ? 200 : 204;
      this.response = body.length ? body : null;
      this.onreadystatechange?.();
    }, 0);
  }
}

/** The metadata requests of a series that reached the server. */
const seriesRetrievals = (SeriesInstanceUID: string) =>
  xhrRequests.filter(url => url.endsWith(`/series/${SeriesInstanceUID}/metadata`));

// The web server of the DICOM JSON manifests.
let webFiles: Record<string, unknown>;
let fetchRequests: string[];

const originalXHR = window.XMLHttpRequest;
const originalFetch = global.fetch;

beforeEach(() => {
  pacs = {};
  webFiles = {};
  xhrRequests = [];
  fetchRequests = [];
  window.XMLHttpRequest = PacsRequest as unknown as typeof XMLHttpRequest;
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    fetchRequests.push(url);
    const body = webFiles[url];
    // jsdom has no Response: the fields that the JSON data source reads.
    return {
      ok: body !== undefined,
      status: body === undefined ? 404 : 200,
      json: async () => body,
    } as Response;
  });
});

const sessions: (() => void)[] = [];

afterEach(() => {
  sessions.splice(0).forEach(end => end());
  displaySetRegistry.clear();
  dicomImageLoader.wadouri.fileManager.purge();
  window.XMLHttpRequest = originalXHR;
  global.fetch = originalFetch;
});

/** Opens files the way the `/local` route does, and gives their file image ids. */
async function openLocalFiles(...datasets: Instance[]) {
  const _meta = { TransferSyntaxUID: { vr: 'UI', Value: ['1.2.840.10008.1.2.1'] } };
  const files = datasets.map(
    (dataset, index) =>
      new File([datasetToDicomBlob({ ...dataset, _meta })], `file-${index}.dcm`, {
        type: 'application/dicom',
      })
  );
  await filesToStudies(files);
  return datasets.map(
    ({ StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID }) =>
      DicomMetadataStore.getInstance(StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID)
        .url as string
  );
}

/** Publishes a manifest whose multiframe instances list a URL for each frame. */
function publishManifest(name: string, instances: Instance[]) {
  const manifestUrl = `${ORIGIN}/manifests/${name}.json`;
  const [{ StudyInstanceUID, PatientID }] = instances;
  webFiles[manifestUrl] = {
    studies: [
      {
        StudyInstanceUID,
        PatientID,
        series: instances.map(instance => ({
          SeriesInstanceUID: instance.SeriesInstanceUID,
          Modality: instance.Modality,
          SeriesNumber: instance.SeriesNumber,
          SeriesDescription: instance.SeriesDescription,
          instances: Array.from({ length: instance.NumberOfFrames ?? 1 }, (_, frame) => ({
            url: `dicomweb:${MEDIA}/${instance.SOPInstanceUID}.dcm?frame=${frame + 1}`,
            metadata: instance,
          })),
        })),
      },
    ],
  };
  return manifestUrl;
}

/** The frame image ids that the manifest gives an instance. */
const manifestFrames = (SOPInstanceUID: string, frames: number) =>
  Array.from(
    { length: frames },
    (_, frame) => `dicomweb:${MEDIA}/${SOPInstanceUID}.dcm?frame=${frame + 1}`
  );

/**
 * The app with the merge of the DICOMweb, local and DICOM JSON data sources;
 * `defaultDataSourceName` is the default data source of the merge.
 */
async function startApp(defaultDataSourceName = 'dicomweb') {
  const commandsManager = new CommandsManager();
  const servicesManager = new ServicesManager(commandsManager);
  servicesManager.registerService(CustomizationService.REGISTRATION);
  servicesManager.services.userAuthenticationService = new UserAuthenticationService();
  const extensionManager = new ExtensionManager({
    commandsManager,
    servicesManager,
    hotkeysManager: new HotkeysManager(commandsManager, servicesManager),
    serviceProvidersManager: new ServiceProvidersManager(),
    appConfig: { defaultDataSourceName: 'merge' },
  });
  await extensionManager.registerExtension(
    { id: '@ohif/extension-default', getDataSourcesModule, getSopClassHandlerModule },
    {},
    [
      {
        sourceName: 'merge',
        friendlyName: 'merge',
        namespace: '@ohif/extension-default.dataSourcesModule.merge',
        configuration: {
          name: 'merge',
          seriesMerge: {
            dataSourceNames: ['dicomweb', 'dicomlocal', 'dicomjson'],
            defaultDataSourceName,
          },
        },
      },
      {
        sourceName: 'dicomweb',
        friendlyName: 'pacs',
        namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
        configuration: {
          name: 'pacs',
          wadoRoot: WADO_ROOT,
          qidoRoot: WADO_ROOT,
          wadoUriRoot: WADO_ROOT,
          imageRendering: 'wadors',
          thumbnailRendering: 'thumbnailDirect',
          enableStudyLazyLoad: true,
          singlepart: 'bulkdata,video',
        },
      },
      {
        sourceName: 'dicomlocal',
        friendlyName: 'dicom local',
        namespace: '@ohif/extension-default.dataSourcesModule.dicomlocal',
        configuration: { friendlyName: 'dicom local' },
      },
      {
        sourceName: 'dicomjson',
        friendlyName: 'dicom json',
        namespace: '@ohif/extension-default.dataSourcesModule.dicomjson',
        configuration: { friendlyName: 'dicom json', name: 'json' },
      },
    ]
  );
  const { customizationService } = servicesManager.services;
  customizationService.setCustomizations(
    getMetadataDisplaySetCustomization({ servicesManager, extensionManager })
  );
  const displaySetService = new DisplaySetService({ servicesManager });
  const hangingProtocolService = {
    // As a protocol without `minSeriesLoaded`: every series before the layout.
    filterSeriesRequiredForRun: (_protocolId: unknown, requests: unknown[]) => ({
      requiredSeries: requests,
      remaining: [],
    }),
    run: jest.fn(),
  };
  Object.assign(servicesManager.services, {
    displaySetService,
    hangingProtocolService,
    uiNotificationService: { show: jest.fn() },
  });
  return { servicesManager, extensionManager, displaySetService };
}

type App = Awaited<ReturnType<typeof startApp>>;

/**
 * The steps of `prepareRoute` and `enterRoute` (platform/app/src/routes/Mode)
 * that read the data source, for `/viewer/<dataSourceName>`: the layout renders
 * between the two.
 */
async function openViewer(app: App, query: URLSearchParams, dataSourceName = 'merge') {
  const { servicesManager, extensionManager, displaySetService } = app;
  extensionManager.setActiveDataSource(dataSourceName);
  const dataSource = extensionManager.getActiveDataSourceOrNull();
  await dataSource.initialize({ params: {}, query });
  const studyInstanceUIDs = dataSource.getStudyInstanceUIDs({ params: {}, query });
  // The layout mounts before the route starts the catalog.
  await flush();
  displaySetService.init(extensionManager, [IMAGE_HANDLER]);
  const controller = new AbortController();
  const cleanups = await defaultRouteInit(
    { servicesManager, studyInstanceUIDs, dataSource, filters: {}, signal: controller.signal },
    'default',
    undefined
  );
  sessions.push(() => {
    controller.abort();
    cleanups.forEach(cleanup => cleanup());
    displaySetService.onModeExit();
  });
  return dataSource;
}

const rowOf = (app: App, SeriesInstanceUID: string) => {
  const rows = (app.displaySetService.getActiveDisplaySets() as Row[]).filter(
    row => row.SeriesInstanceUID === SeriesInstanceUID
  );
  expect(rows).toHaveLength(1);
  return rows[0];
};

const ownerOf = (StudyInstanceUID: string, SeriesInstanceUID: string) =>
  (DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID) as { dataSourceName?: string })
    .dataSourceName;

/** The server has R, the user opened L (3 frames), the manifest has J (2 frames). */
async function threeSourceStudy() {
  const study = newStudy();
  const { StudyInstanceUID } = study;
  pacs[StudyInstanceUID] = [ct(StudyInstanceUID, study.remote, 1, 1)];
  const [localUrl] = await openLocalFiles(ct(StudyInstanceUID, study.local, 3, 2));
  const manifestUrl = publishManifest(`study-${uid}`, [ct(StudyInstanceUID, study.json, 2, 3)]);
  return { ...study, localUrl, manifestUrl };
}

/** Each row of `study` is of the data source that has the series, with its frames. */
function expectRowsOfTheirSources(app: App, study: Awaited<ReturnType<typeof threeSourceStudy>>) {
  const { StudyInstanceUID } = study;
  const remote = rowOf(app, study.remote);
  const local = rowOf(app, study.local);
  const json = rowOf(app, study.json);
  expect(remote.dataSourceName).toBe('dicomweb');
  expect(remote.imageIds).toEqual([
    `wadors:${WADO_ROOT}/studies/${StudyInstanceUID}/series/${study.remote}` +
      `/instances/${study.remote}.1/frames/1`,
  ]);
  // The frames of the local file, from the local data source.
  expect(local.dataSourceName).toBe('dicomlocal');
  expect(local.imageIds).toEqual([1, 2, 3].map(frame => `${study.localUrl}?frame=${frame}`));
  // The frames of the manifest, from the DICOM JSON data source.
  expect(json.dataSourceName).toBe('dicomjson');
  expect(json.imageIds).toEqual(manifestFrames(`${study.json}.1`, 2));
  // Neither has a thumbnail getter, so no thumbnail request goes to the server.
  expect(local.getThumbnailSrc).toBeUndefined();
  expect(json.getThumbnailSrc).toBeUndefined();

  expect(ownerOf(StudyInstanceUID, study.remote)).toBe('dicomweb');
  expect(ownerOf(StudyInstanceUID, study.local)).toBe('dicomlocal');
  expect(ownerOf(StudyInstanceUID, study.json)).toBe('dicomjson');
  // The server only heard of its own series, and once.
  expect(seriesRetrievals(study.remote)).toHaveLength(1);
  expect(xhrRequests.filter(url => url.includes(study.local) || url.includes(study.json))).toEqual(
    []
  );
}

describe('a merge whose default is a DICOMweb server, with local files and a DICOM JSON manifest', () => {
  it('gives each series to its data source when the mode route opens the study', async () => {
    const study = await threeSourceStudy();
    const app = await startApp();

    await openViewer(
      app,
      new URLSearchParams({ StudyInstanceUIDs: study.StudyInstanceUID, url: study.manifestUrl })
    );
    await until(() => app.displaySetService.getActiveDisplaySets().length === 3);

    expectRowsOfTheirSources(app, study);
  });

  it('gives each series to its data source when the study browser asks for the study', async () => {
    const study = await threeSourceStudy();
    const app = await startApp();
    const merge = app.extensionManager.getDataSources('merge')[0];
    // The worklist listed the study of the manifest.
    await merge.initialize({ params: {}, query: new URLSearchParams({ url: study.manifestUrl }) });
    // The mode opened another study of the patient, without the manifest.
    const other = newStudy();
    pacs[other.StudyInstanceUID] = [ct(other.StudyInstanceUID, other.remote)];
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await openViewer(app, new URLSearchParams({ StudyInstanceUIDs: other.StudyInstanceUID }));
    await until(() => app.displaySetService.getActiveDisplaySets().length === 1);
    warn.mockRestore();

    // As the study browser asks: `madeInClient`, and no requests back.
    await requestDisplaySetCreationForStudy(
      merge,
      app.displaySetService,
      study.StudyInstanceUID,
      true
    );

    // The answer comes when the series are delivered.
    expect(app.displaySetService.getActiveDisplaySets()).toHaveLength(4);
    expectRowsOfTheirSources(app, study);
  });

  it('loads a series that two data sources have from the first in the configured order only', async () => {
    const study = newStudy();
    const { StudyInstanceUID } = study;
    const shared = ct(StudyInstanceUID, study.shared, 2, 4);
    pacs[StudyInstanceUID] = [ct(StudyInstanceUID, study.remote), shared];
    const manifestUrl = publishManifest(`shared-${uid}`, [
      ct(StudyInstanceUID, study.json, 1, 3),
      shared,
    ]);
    const query = new URLSearchParams({ StudyInstanceUIDs: StudyInstanceUID, url: manifestUrl });
    const app = await startApp('dicomweb');

    await openViewer(app, query);
    await until(() => app.displaySetService.getActiveDisplaySets().length === 3);

    const row = rowOf(app, study.shared);
    expect(row.dataSourceName).toBe('dicomweb');
    expect(ownerOf(StudyInstanceUID, study.shared)).toBe('dicomweb');
    expect(row.imageIds).toEqual(
      [1, 2].map(
        frame =>
          `wadors:${WADO_ROOT}/studies/${StudyInstanceUID}/series/${study.shared}` +
          `/instances/${study.shared}.1/frames/${frame}`
      )
    );
    // The manifest did not deliver its copy: the stored instance is the server's.
    const [instance] = DicomMetadataStore.getSeries(StudyInstanceUID, study.shared).instances;
    expect(instance.url).toBeUndefined();
    expect(rowOf(app, study.json).dataSourceName).toBe('dicomjson');
  });

  it('loads a series that two data sources have from the manifest when the manifest is the default', async () => {
    const study = newStudy();
    const { StudyInstanceUID } = study;
    const shared = ct(StudyInstanceUID, study.shared, 2, 4);
    pacs[StudyInstanceUID] = [ct(StudyInstanceUID, study.remote), shared];
    const manifestUrl = publishManifest(`shared-${uid}`, [shared]);
    const query = new URLSearchParams({ StudyInstanceUIDs: StudyInstanceUID, url: manifestUrl });
    const app = await startApp('dicomjson');

    await openViewer(app, query);
    await until(() => app.displaySetService.getActiveDisplaySets().length === 2);

    const row = rowOf(app, study.shared);
    expect(row.dataSourceName).toBe('dicomjson');
    expect(row.imageIds).toEqual(manifestFrames(`${study.shared}.1`, 2));
    // The server was asked for the study, and never for the series of the manifest.
    expect(seriesRetrievals(study.shared)).toEqual([]);
    expect(seriesRetrievals(study.remote)).toHaveLength(1);
    expect(rowOf(app, study.remote).dataSourceName).toBe('dicomweb');
  });

  it.each(['dicomweb', 'dicomjson'])(
    'publishes only the winning summary once when %s is preferred',
    async preferred => {
      const study = newStudy();
      const { StudyInstanceUID } = study;
      pacs[StudyInstanceUID] = [ct(StudyInstanceUID, study.shared, 1, 4)];
      const manifestUrl = publishManifest(`shared-${uid}`, [
        ct(StudyInstanceUID, study.shared, 1, 99),
      ]);
      const app = await startApp(preferred);
      const published = [];
      const { unsubscribe } = DicomMetadataStore.subscribe(
        DicomMetadataStore.EVENTS.SERIES_ADDED,
        ({ seriesSummaryMetadata }) => {
          const summary = seriesSummaryMetadata?.find(
            item => item.SeriesInstanceUID === study.shared
          );
          if (summary) {
            published.push({ ...summary });
          }
        }
      );
      try {
        await openViewer(
          app,
          new URLSearchParams({ StudyInstanceUIDs: StudyInstanceUID, url: manifestUrl })
        );
        await until(() => app.displaySetService.getActiveDisplaySets().length === 1);
        const expected = {
          dataSourceName: preferred,
          SeriesNumber: preferred === 'dicomweb' ? '4' : 99,
        };
        expect(published).toEqual([expect.objectContaining(expected)]);
        const series = DicomMetadataStore.getSeries(StudyInstanceUID, study.shared);
        expect(series).toMatchObject(expected);
        expect(series.instances).toHaveLength(1);
        expect(series.instances[0].SeriesNumber).toBe(expected.SeriesNumber);
        expect(series.SeriesDescription).toBe(preferred === 'dicomweb' ? undefined : 'series 99');
      } finally {
        unsubscribe();
      }
    }
  );

  it('a new session takes a series from the member that has it when its former owner is gone', async () => {
    const study = newStudy();
    const { StudyInstanceUID } = study;
    const shared = ct(StudyInstanceUID, study.shared, 1, 4);
    const manifestUrl = publishManifest(`shared-${uid}`, [shared]);
    const app = await startApp('dicomweb');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    // The server has nothing yet, so the manifest gives the series.
    await openViewer(
      app,
      new URLSearchParams({ StudyInstanceUIDs: StudyInstanceUID, url: manifestUrl })
    );
    expect(rowOf(app, study.shared).dataSourceName).toBe('dicomjson');
    endDataSourceSession();
    sessions.splice(0).forEach(end => end());
    webFiles = {};
    const members = app.extensionManager.getDataSources('dicomjson')[0].retrieve.series;
    jest.spyOn(members, 'metadata').mockRejectedValue(new Error('offline'));
    deleteStudyMetadataPromise(StudyInstanceUID);
    pacs[StudyInstanceUID] = [shared];

    await openViewer(app, new URLSearchParams({ StudyInstanceUIDs: StudyInstanceUID }));

    const row = rowOf(app, study.shared);
    expect(row.dataSourceName).toBe('dicomweb');
    expect(row.imageIds).toEqual([expect.stringContaining(`wadors:${WADO_ROOT}`)]);
    warn.mockRestore();
  });

  it('keeps already opened files if a higher priority server also lists the series', async () => {
    const study = newStudy();
    const { StudyInstanceUID } = study;
    pacs[StudyInstanceUID] = [ct(StudyInstanceUID, study.shared, 1, 4)];
    await openLocalFiles(ct(StudyInstanceUID, study.shared, 1, 91));
    const app = await startApp('dicomweb');
    const manifestUrl = publishManifest(`shared-${uid}`, [ct(StudyInstanceUID, study.json, 1, 2)]);
    await openViewer(
      app,
      new URLSearchParams({ StudyInstanceUIDs: StudyInstanceUID, url: manifestUrl })
    );
    await until(() => app.displaySetService.getActiveDisplaySets().length === 2);
    const row = rowOf(app, study.shared);
    expect(row.dataSourceName).toBe('dicomlocal');
    expect(row.imageIds[0]).toMatch(/^dicomfile:/);
    expect(seriesRetrievals(study.shared)).toEqual([]);
    expect(DicomMetadataStore.getSeries(StudyInstanceUID, study.shared)).toMatchObject({
      SeriesNumber: 91,
      dataSourceName: 'dicomlocal',
    });
  });

  it('reads the Part 10 bytes of a local instance from its file, not from the server', async () => {
    const study = newStudy();
    const { StudyInstanceUID } = study;
    pacs[StudyInstanceUID] = [ct(StudyInstanceUID, study.remote, 1, 1)];
    const dataset = ct(StudyInstanceUID, study.local, 1, 2);
    await openLocalFiles(dataset);
    const app = await startApp();
    // Without `?url=`, the DICOM JSON data source of the merge has no manifest.
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await openViewer(app, new URLSearchParams({ StudyInstanceUIDs: StudyInstanceUID }));
    await until(() => app.displaySetService.getActiveDisplaySets().length === 2);

    expect(warn).toHaveBeenCalledWith(
      "[MergeDataSource] initialize from 'dicomjson' failed:",
      expect.objectContaining({ message: 'Missing required "url" query parameter' })
    );
    const row = rowOf(app, study.local);
    // As the RTSTRUCT and parametric map loaders ask for it.
    const bytes = await derivedDisplaySets.retrievePart10(
      getDisplaySetDataSource(row, app.extensionManager),
      row.instance
    );
    const read = dcmjs.data.DicomMessage.readFile(bytes);
    expect(dcmjs.data.DicomMetaDictionary.naturalizeDataset(read.dict).SOPInstanceUID).toBe(
      dataset.SOPInstanceUID
    );
    expect(xhrRequests.filter(url => url.includes(study.local))).toEqual([]);
    expect(fetchRequests).toEqual([]);
    warn.mockRestore();
  });
});

describe('the local data source of its own route (/viewer/dicomlocal)', () => {
  it('delivers the series of the opened files through the requests that the route starts', async () => {
    const study = newStudy();
    const [localUrl] = await openLocalFiles(ct(study.StudyInstanceUID, study.local, 3, 2));
    const app = await startApp();

    await openViewer(
      app,
      new URLSearchParams({ StudyInstanceUIDs: study.StudyInstanceUID }),
      'dicomlocal'
    );

    const row = rowOf(app, study.local);
    expect(row.dataSourceName).toBe('dicomlocal');
    expect(row.imageIds).toEqual([1, 2, 3].map(frame => `${localUrl}?frame=${frame}`));
    expect(xhrRequests).toEqual([]);
  });
});
