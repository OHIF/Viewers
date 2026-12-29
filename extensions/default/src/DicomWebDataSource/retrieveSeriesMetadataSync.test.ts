import { DicomMetadataStore, classes, utils } from '@ohif/core';
import { createDicomWebApi } from './index';
import { endDataSourceSession } from '../dataSourceSession';

// The codec entry points of the image loader do not resolve under jest.
jest.mock('@cornerstonejs/dicom-image-loader', () => ({
  __esModule: true,
  default: { prefetchPart10Instance: jest.fn() },
}));

const WADO_ROOT = 'https://pacs.example/wado';
const SERIES_A = '1.2.3.1';
const SERIES_B = '1.2.3.2';

let studyCount = 0;

/** DICOM JSON of one CT instance, as a study metadata request gives it. */
const instanceJson = (study: string, series: string, sop: string) => ({
  '0020000D': { vr: 'UI', Value: [study] },
  '0020000E': { vr: 'UI', Value: [series] },
  '00080018': { vr: 'UI', Value: [sop] },
  '00080016': { vr: 'UI', Value: ['1.2.840.10008.5.1.4.1.1.2'] },
  '00080060': { vr: 'CS', Value: ['CT'] },
  '0008103E': { vr: 'LO', Value: [`Series ${series}`] },
});

/**
 * An eager (no lazy load) data source over a study with two instances in
 * series A and one in series B. Each test gets its own study, because the
 * metadata store and the study metadata cache live for the whole file.
 */
function eagerStudy() {
  const StudyInstanceUID = `1.2.3.${++studyCount}`;
  const dataSource = createDicomWebApi(
    { name: 'eager', wadoRoot: WADO_ROOT, qidoRoot: WADO_ROOT, imageRendering: 'wadors' },
    {
      services: { userAuthenticationService: { getAuthorizationHeader: () => ({}) } },
    }
  );
  dataSource.initialize({ params: {}, query: new URLSearchParams() });
  const client = dataSource.retrieve.getWadoDicomWebClient();
  client.retrieveStudyMetadata = jest
    .fn()
    .mockResolvedValue([
      instanceJson(StudyInstanceUID, SERIES_A, `${StudyInstanceUID}.1`),
      instanceJson(StudyInstanceUID, SERIES_A, `${StudyInstanceUID}.2`),
      instanceJson(StudyInstanceUID, SERIES_B, `${StudyInstanceUID}.3`),
    ]);
  const imageIdOf = (series: string, sop: string) =>
    `wadors:${WADO_ROOT}/studies/${StudyInstanceUID}/series/${series}/instances/${StudyInstanceUID}.${sop}/frames/1`;
  return { dataSource, client, StudyInstanceUID, imageIdOf };
}

const instancesOf = (StudyInstanceUID: string, series: string) =>
  DicomMetadataStore.getSeries(StudyInstanceUID, series)?.instances ?? [];

describe('DicomWebDataSource series metadata without lazy load', () => {
  let addInstances: jest.SpyInstance;
  let addImageIdToUIDs: jest.SpyInstance;
  let seriesAdded: { StudyInstanceUID: string; SeriesInstanceUID: string }[];
  let unsubscribe: () => void;

  beforeEach(() => {
    addInstances = jest.spyOn(DicomMetadataStore, 'addInstances');
    addImageIdToUIDs = jest.spyOn(classes.MetadataProvider, 'addImageIdToUIDs');
    seriesAdded = [];
    ({ unsubscribe } = DicomMetadataStore.subscribe(
      DicomMetadataStore.EVENTS.INSTANCES_ADDED,
      ({ StudyInstanceUID, SeriesInstanceUID }) =>
        seriesAdded.push({ StudyInstanceUID, SeriesInstanceUID })
    ));
  });

  afterEach(() => {
    unsubscribe();
    jest.restoreAllMocks();
  });

  it('keeps the direct call: every series published, summaries keyed by series', async () => {
    const { dataSource, StudyInstanceUID, imageIdOf } = eagerStudy();

    const result = await dataSource.retrieve.series.metadata({ StudyInstanceUID });

    expect(Array.isArray(result)).toBe(false);
    expect(Object.keys(result)).toEqual([SERIES_A, SERIES_B]);
    expect(result[SERIES_A]).toMatchObject({
      StudyInstanceUID,
      SeriesInstanceUID: SERIES_A,
      SeriesDescription: `Series ${SERIES_A}`,
      Modality: 'CT',
    });
    expect(seriesAdded).toEqual([
      { StudyInstanceUID, SeriesInstanceUID: SERIES_A },
      { StudyInstanceUID, SeriesInstanceUID: SERIES_B },
    ]);
    expect(instancesOf(StudyInstanceUID, SERIES_A)).toHaveLength(2);
    expect(instancesOf(StudyInstanceUID, SERIES_B)).toHaveLength(1);
    expect(instancesOf(StudyInstanceUID, SERIES_B)[0].imageId).toBe(imageIdOf(SERIES_B, '3'));
    expect(addImageIdToUIDs).toHaveBeenCalledTimes(3);
  });

  it('leaves summary publication to a merge until the winning source is known', async () => {
    const { dataSource, StudyInstanceUID } = eagerStudy();
    const requests = await dataSource.retrieve.series.metadata({
      StudyInstanceUID,
      returnPromises: true,
      deferSeriesMetadata: true,
    });
    expect(requests.map(({ metadata }) => metadata.SeriesInstanceUID)).toEqual([
      SERIES_A,
      SERIES_B,
    ]);
    expect(DicomMetadataStore.getSeries(StudyInstanceUID, SERIES_A)).toBeUndefined();
    expect(DicomMetadataStore.getSeries(StudyInstanceUID, SERIES_B)).toBeUndefined();
    expect(seriesAdded).toEqual([]);
    expect(addImageIdToUIDs).not.toHaveBeenCalled();
  });

  it('with returnPromises, registers the summaries and gives one start per series, publishing nothing yet', async () => {
    const { dataSource, StudyInstanceUID } = eagerStudy();

    const series = await dataSource.retrieve.series.metadata({
      StudyInstanceUID,
      returnPromises: true,
    });

    expect(series).toEqual([
      {
        metadata: expect.objectContaining({ StudyInstanceUID, SeriesInstanceUID: SERIES_A }),
        start: expect.any(Function),
      },
      {
        metadata: expect.objectContaining({ StudyInstanceUID, SeriesInstanceUID: SERIES_B }),
        start: expect.any(Function),
      },
    ]);
    expect(DicomMetadataStore.getSeries(StudyInstanceUID, SERIES_B)).toMatchObject({
      SeriesDescription: `Series ${SERIES_B}`,
      Modality: 'CT',
    });
    expect(instancesOf(StudyInstanceUID, SERIES_A)).toHaveLength(0);
    expect(seriesAdded).toEqual([]);
    expect(addInstances).not.toHaveBeenCalled();
    expect(addImageIdToUIDs).not.toHaveBeenCalled();
  });

  it('start publishes its own series once; a series never started leaves nothing behind', async () => {
    const { dataSource, StudyInstanceUID, imageIdOf } = eagerStudy();
    const [seriesA] = await dataSource.retrieve.series.metadata({
      StudyInstanceUID,
      returnPromises: true,
    });

    const first = seriesA.start();
    expect(seriesA.start()).toBe(first);
    const instances = await first;
    await seriesA.start();

    expect(instances.map(({ SOPInstanceUID }) => SOPInstanceUID)).toEqual([
      `${StudyInstanceUID}.1`,
      `${StudyInstanceUID}.2`,
    ]);
    expect(seriesAdded).toEqual([{ StudyInstanceUID, SeriesInstanceUID: SERIES_A }]);
    expect(addInstances).toHaveBeenCalledTimes(1);
    expect(instancesOf(StudyInstanceUID, SERIES_A)[0].imageId).toBe(imageIdOf(SERIES_A, '1'));
    // Series B went to another data source: none of its instances, and (above)
    // none of its image ids in the metadata provider.
    expect(addImageIdToUIDs.mock.calls.map(([imageId]) => imageId)).toEqual([
      imageIdOf(SERIES_A, '1'),
      imageIdOf(SERIES_A, '2'),
    ]);
    expect(instancesOf(StudyInstanceUID, SERIES_B)).toHaveLength(0);
  });

  it('start rejects with no request and publishes nothing once the viewer session ended', async () => {
    const { dataSource, StudyInstanceUID } = eagerStudy();
    const [seriesA] = await dataSource.retrieve.series.metadata({
      StudyInstanceUID,
      returnPromises: true,
    });
    const resolveBulkDataTags = jest.spyOn(utils, 'resolveBulkDataTags');

    endDataSourceSession();

    await expect(seriesA.start()).rejects.toMatchObject({ name: 'AbortError' });
    expect(resolveBulkDataTags).not.toHaveBeenCalled();
    expect(addInstances).not.toHaveBeenCalled();
    expect(addImageIdToUIDs).not.toHaveBeenCalled();
  });

  it('a series whose session ends while it is delivered publishes nothing', async () => {
    const { dataSource, StudyInstanceUID } = eagerStudy();
    const [seriesA] = await dataSource.retrieve.series.metadata({
      StudyInstanceUID,
      returnPromises: true,
    });

    const delivery = seriesA.start();
    endDataSourceSession();

    await expect(delivery).rejects.toMatchObject({ name: 'AbortError' });
    expect(addInstances).not.toHaveBeenCalled();
    expect(addImageIdToUIDs).not.toHaveBeenCalled();
    expect(instancesOf(StudyInstanceUID, SERIES_A)).toHaveLength(0);
  });
});
