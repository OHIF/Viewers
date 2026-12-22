/**
 * What one viewer session leaves for the next: the metadata cache of the
 * DICOMweb data source and the studies in `DicomMetadataStore`.
 *
 * Real: the data source, dicomweb-client, the session, the metadata store and
 * its provider. Stand-in: the archives (XMLHttpRequest).
 */
import dcmjs from 'dcmjs';
import { DicomMetadataStore, classes, utils } from '@ohif/core';
import { endDataSourceSession } from '../dataSourceSession';
import { createDicomWebApi } from './index';

// The codec entry points of the image loader do not resolve under jest.
jest.mock('@cornerstonejs/dicom-image-loader', () => ({
  __esModule: true,
  default: { prefetchPart10Instance: jest.fn() },
}));

const { denaturalizeDataset } = dcmjs.data.DicomMetaDictionary;
const A = 'https://a.example/dicomweb';
const B = 'https://b.example/dicomweb';

type Request = { url: string; authorization?: string; answer: () => void };

/** The series of each archive, by root. Each instance is one PET image. */
let archives: Record<string, Record<string, object>>;
/** The status of a series request that fails now, by series, or of the study's under `list`. */
let failures: Record<string, number>;
let requests: Request[];
/** When set, a request waits for its `answer`. */
let hold: boolean;
let token: string;
let study: string;
let studyCount = 0;

class ArchiveRequest {
  readyState = 0;
  status = 0;
  response: unknown;
  responseType = '';
  onreadystatechange?: () => void;
  private url = '';
  private authorization?: string;
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    if (name === 'Authorization') {
      this.authorization = value;
    }
  }
  getResponseHeader() {
    return 'application/dicom+json';
  }
  send() {
    const root = Object.keys(archives).find(key => this.url.startsWith(key));
    const path = this.url.slice(`${root}/studies/${study}`.length);
    const answer = () => {
      const [, seriesPath] = /^\/series\/([^/]+)\/metadata$/.exec(path) ?? [];
      const wanted =
        seriesPath ?? new URL(this.url).searchParams.get('SeriesInstanceUID') ?? undefined;
      const instances = Object.entries(archives[root])
        .filter(([series]) => !wanted || series === wanted)
        .map(([SeriesInstanceUID, attributes]) => ({
          StudyInstanceUID: study,
          SeriesInstanceUID,
          SOPInstanceUID: `${SeriesInstanceUID}.1`,
          Modality: 'PT',
          ...attributes,
        }));
      this.readyState = 4;
      this.status = failures[seriesPath ?? 'list'] ?? 200;
      this.response = instances.map(instance => denaturalizeDataset(instance));
      this.onreadystatechange();
    };
    requests.push({ url: this.url, authorization: this.authorization, answer });
    if (!hold) {
      setTimeout(answer, 0);
    }
  }
}

const originalXHR = window.XMLHttpRequest;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  study = `1.2.826.0.1.3680043.20.${++studyCount}`;
  archives = { [A]: { '1.1': {}, '1.2': {} } };
  failures = {};
  requests = [];
  hold = false;
  token = 'first';
  window.XMLHttpRequest = ArchiveRequest as unknown as typeof XMLHttpRequest;
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  leave();
  window.XMLHttpRequest = originalXHR;
  jest.restoreAllMocks();
});

/** A mode route opens an archive: each entry initializes the data source again. */
function enter(root = A, configuration = {}) {
  const dataSource = createDicomWebApi(
    // As in the shipped configurations, where three archives are named `aws`.
    {
      name: 'aws',
      wadoRoot: root,
      qidoRoot: root,
      imageRendering: 'wadors',
      enableStudyLazyLoad: true,
      ...configuration,
    },
    {
      services: {
        userAuthenticationService: { getAuthorizationHeader: () => ({ Authorization: token }) },
      },
    }
  );
  dataSource.initialize({ params: {}, query: new URLSearchParams() });
  return dataSource;
}

/** What the default extension does first when a mode exits. */
const leave = endDataSourceSession;

/** Loads the study as the route does, and gives the series that were delivered. */
async function load(dataSource, seriesInstanceUID?: string[]) {
  const series = await dataSource.retrieve.series.metadata({
    StudyInstanceUID: study,
    filters: seriesInstanceUID ? { seriesInstanceUID } : {},
    returnPromises: true,
  });
  const results = await Promise.allSettled(series.map(({ start }) => start()));
  return series
    .filter((_request, index) => results[index].status === 'fulfilled')
    .map(({ metadata }) => metadata.SeriesInstanceUID);
}

const asked = (path: string) => requests.filter(({ url }) => url.includes(path));

describe('the metadata cache of the DICOMweb data source', () => {
  it('asks each archive for its own copy of a study, also when they share a name', async () => {
    archives[B] = { '1.3': {} };
    await expect(load(enter(A))).resolves.toEqual(['1.1', '1.2']);
    leave();

    await expect(load(enter(B))).resolves.toEqual(['1.3']);
    expect(asked(A)).toHaveLength(3);
    expect(asked(B)).toHaveLength(2);
  });

  it('keeps the answer of a series filter apart from the whole study', async () => {
    await expect(load(enter(), ['1.2'])).resolves.toEqual(['1.2']);
    leave();
    await expect(load(enter())).resolves.toEqual(['1.1', '1.2']);
    leave();
    const count = requests.length;

    // Both answers stay hot.
    await expect(load(enter(), ['1.2'])).resolves.toEqual(['1.2']);
    leave();
    await expect(load(enter())).resolves.toEqual(['1.1', '1.2']);
    expect(requests).toHaveLength(count);
  });

  it.each([true, false])(
    'asks again for a study whose request failed (lazy load: %s)',
    async enableStudyLazyLoad => {
      failures = { list: 503 };
      await expect(load(enter(A, { enableStudyLazyLoad }))).rejects.toMatchObject({ status: 503 });
      leave();
      failures = {};

      await expect(load(enter(A, { enableStudyLazyLoad }))).resolves.toEqual(['1.1', '1.2']);
      leave();
      // The other load strategy has an answer of another shape.
      await expect(load(enter(A, { enableStudyLazyLoad: !enableStudyLazyLoad }))).resolves.toEqual([
        '1.1',
        '1.2',
      ]);
    }
  );

  it('asks again only for the series that failed, with the authorization of the new session', async () => {
    failures = { '1.2': 401 };
    await expect(load(enter())).resolves.toEqual(['1.1']);
    leave();
    failures = {};
    token = 'renewed';

    await expect(load(enter())).resolves.toEqual(['1.1', '1.2']);
    expect(asked('/series?')).toHaveLength(1);
    expect(asked('/series/1.1/')).toHaveLength(1);
    expect(asked('/series/1.2/').map(({ authorization }) => authorization)).toEqual([
      'first',
      'renewed',
    ]);
  });
});

describe('an answer that arrives after the viewer session ended', () => {
  /** Leaves while the request for `path` is under way, then lets it answer. */
  async function leaveDuring(path: string) {
    const added = jest.fn();
    const subscriptions = [
      DicomMetadataStore.EVENTS.SERIES_ADDED,
      DicomMetadataStore.EVENTS.INSTANCES_ADDED,
    ].map(event => DicomMetadataStore.subscribe(event, () => added(event)));
    const addImageId = jest.spyOn(classes.MetadataProvider, 'addImageIdToUIDs');
    hold = true;
    const loading = load(enter()).catch(error => error);
    if (path !== '/series?') {
      asked('/series?')[0].answer();
      await flush();
      added.mockClear();
    }
    leave();
    asked(path).forEach(({ answer }) => answer());
    const result = await loading;
    subscriptions.forEach(({ unsubscribe }) => unsubscribe());
    hold = false;
    return { added, addImageId, result };
  }

  it('publishes no series list', async () => {
    const { added, result } = await leaveDuring('/series?');

    expect(result).toMatchObject({ name: 'AbortError' });
    expect(added).not.toHaveBeenCalled();
    expect(DicomMetadataStore.getStudy(study)).toBeUndefined();
  });

  it('publishes no instances, and the next session reads that answer from the cache', async () => {
    const { added, addImageId, result } = await leaveDuring('/metadata');

    expect(result).toEqual([]);
    expect(added).not.toHaveBeenCalled();
    expect(addImageId).not.toHaveBeenCalled();
    expect(DicomMetadataStore.getInstance(study, '1.1', '1.1.1')).toBeUndefined();

    const count = requests.length;
    await expect(load(enter())).resolves.toEqual(['1.1', '1.2']);
    expect(requests).toHaveLength(count);
    expect(DicomMetadataStore.getInstance(study, '1.1', '1.1.1')).toBeDefined();
  });

  it('publishes no instances when the session ends while their bulk data is read', async () => {
    const resolveBulkData = jest
      .spyOn(utils, 'resolveBulkDataTags')
      .mockImplementationOnce(async () => leave());

    await expect(load(enter())).resolves.toEqual([]);

    expect(resolveBulkData).toHaveBeenCalled();
    expect(DicomMetadataStore.getInstance(study, '1.1', '1.1.1')).toBeUndefined();
  });
});

describe('the studies that an ended session left in the metadata store', () => {
  const patient = (PatientName: string, PatientWeight: number) => ({ PatientName, PatientWeight });

  const seriesInStore = () =>
    DicomMetadataStore.getStudy(study).series.map(({ SeriesInstanceUID }) => SeriesInstanceUID);

  it('gives another archive its own patient, PET weight and images, and keeps opened files', async () => {
    archives = {
      [A]: { '1.1': patient('First^Copy', 70), '1.9': patient('First^Copy', 70) },
      [B]: { '1.1': patient('Second^Copy', 50) },
    };
    // As the /local route adds a file.
    DicomMetadataStore.addInstance({
      StudyInstanceUID: study,
      SeriesInstanceUID: '1.5',
      SOPInstanceUID: '1.5.1',
      url: 'dicomfile:0',
    });
    await load(enter(A));
    DicomMetadataStore.updateMetadataForSeries(study, '1.1', { PatientWeight: 100 });
    leave();

    const dataSource = enter(B);
    await load(dataSource);

    const instance = DicomMetadataStore.getInstance(study, '1.1', '1.1.1');
    expect(Number(instance.PatientWeight)).toBe(50);
    expect(String(instance.PatientName)).toContain('Second^Copy');
    expect(dataSource.getImageIdsForInstance({ instance })).toContain(B);
    expect(seriesInStore()).toEqual(['1.5', '1.1']);
    expect(DicomMetadataStore.getInstance(study, '1.5', '1.5.1').url).toBe('dicomfile:0');
  });

  it('keeps an edited PET weight for the same archive, with no request', async () => {
    archives[A]['1.1'] = patient('First^Copy', 70);
    await load(enter());
    DicomMetadataStore.updateMetadataForSeries(study, '1.1', { PatientWeight: 100 });
    leave();
    const count = requests.length;

    await expect(load(enter())).resolves.toEqual(['1.1', '1.2']);

    expect(requests).toHaveLength(count);
    expect(DicomMetadataStore.getInstance(study, '1.1', '1.1.1').PatientWeight).toBe(100);
    expect(seriesInStore()).toEqual(['1.1', '1.2']);
  });
});
