import { DicomMetadataStore } from '@ohif/core';
import { createDicomJSONApi } from './index';

const ORIGIN = window.location.origin;
const AUTHORIZATION = 'Bearer viewer-token';
const { EVENTS } = DicomMetadataStore;

/** A DICOM JSON data source of a viewer whose user is signed in. */
const createJSONSource = () =>
  createDicomJSONApi(
    { name: 'json' },
    {
      services: {
        userAuthenticationService: {
          getAuthorizationHeader: () => ({ Authorization: AUTHORIZATION }),
        },
      },
    }
  );

// jsdom has no fetch: a server whose answers the tests give, and whose requests
// fail with an AbortError when their signal aborts, as fetch does.
const originalFetch = global.fetch;
let requests;
let answers;

beforeEach(() => {
  requests = [];
  answers = {};
  global.fetch = jest.fn(
    /** @returns {Promise<any>} the fields of a Response that the data source reads */
    (url, init = {}) =>
      new Promise((resolve, reject) => {
        const request = { url: String(url), init };
        requests.push(request);
        const abort = () => reject(new DOMException('The request was aborted.', 'AbortError'));
        init.signal?.addEventListener('abort', abort, { once: true });
        /** @param {{ status?: number, bytes?: number[], json?: unknown }} [answer] */
        request.respond = ({ status = 200, bytes = [], json } = {}) =>
          resolve({
            ok: status >= 200 && status < 300,
            status,
            arrayBuffer: async () => new Uint8Array(bytes).buffer,
            json: async () => json,
          });
        const answer = answers[request.url];
        if (answer) {
          request.respond(answer);
        }
      })
  );
});

afterEach(() => {
  global.fetch = originalFetch;
});

const bytesOf = buffer => Array.from(new Uint8Array(buffer));

describe('retrieve.part10 of the DICOM JSON data source', () => {
  it('fetches the file of a dicomweb: url without its frame selector, and without the viewer authorization', async () => {
    const source = createJSONSource();
    const fileUrl = 'https://files.example.com/rt.dcm';
    answers[fileUrl] = { bytes: [1, 2, 3] };
    const signal = new AbortController().signal;

    const buffer = await source.retrieve.part10({
      instance: { url: `dicomweb:${fileUrl}?frame=1` },
      signal,
    });

    expect(bytesOf(buffer)).toEqual([1, 2, 3]);
    expect(requests).toHaveLength(1);
    const [{ url, init }] = requests;
    expect(url).toBe(fileUrl);
    expect(init.signal).toBe(signal);
    // The files of a manifest can be on any server: no authorization goes with them.
    expect({ ...init, signal: undefined }).toEqual({
      method: 'GET',
      credentials: 'same-origin',
      signal: undefined,
    });
  });

  it.each([
    [
      'a wadouri: image id, without its frame selector',
      {
        url: 'wadouri:https://pacs.example.com/wado?requestType=WADO&frame=3&contentType=application%2Fdicom',
      },
      'https://pacs.example.com/wado?requestType=WADO&contentType=application%2Fdicom',
    ],
    [
      'an HTTPS URL',
      { url: 'https://files.example.com/seg.dcm' },
      'https://files.example.com/seg.dcm',
    ],
    ['a URL on the page server', { url: 'dicomweb:/files/rt.dcm' }, `${ORIGIN}/files/rt.dcm`],
    [
      'the wadoUri of the instance before its url',
      {
        wadoUri: 'https://pacs.example.com/wado?objectUID=9',
        url: 'dicomweb:https://other.example.com/x.dcm',
      },
      'https://pacs.example.com/wado?objectUID=9',
    ],
    [
      'a blob: URL, whole',
      { url: `blob:${ORIGIN}/0d3c7f1e?frame=1` },
      `blob:${ORIGIN}/0d3c7f1e?frame=1`,
    ],
    [
      'the blob: URL of an image id, whole',
      { url: `dicomweb:blob:${ORIGIN}/0d3c7f1e` },
      `blob:${ORIGIN}/0d3c7f1e`,
    ],
  ])('fetches %s', async (_name, instance, expected) => {
    const source = createJSONSource();
    answers[expected] = { bytes: [9] };

    await expect(source.retrieve.part10({ instance })).resolves.toBeInstanceOf(ArrayBuffer);

    expect(requests.map(({ url }) => url)).toEqual([expected]);
  });

  it('rejects an instance without a URL that it can fetch, and fetches nothing', async () => {
    const source = createJSONSource();

    for (const instance of [undefined, {}, { url: '' }]) {
      await expect(source.retrieve.part10({ instance })).rejects.toThrow(
        'This DICOM JSON instance has no URL of its Part 10 object.'
      );
    }
    for (const [url, scheme] of [
      ['dicomfile:0', 'dicomfile:'],
      ['wadors:https://pacs.example.com/studies/1/series/2/instances/3/frames/1', 'wadors:'],
      ['data:application/dicom;base64,AAAA', 'data:'],
    ]) {
      await expect(source.retrieve.part10({ instance: { url } })).rejects.toThrow(
        `The DICOM JSON data source does not retrieve "${scheme}" URLs.`
      );
    }
    await expect(
      source.retrieve.part10({ instance: { url: 'dicomweb:https://[bad' } })
    ).rejects.toThrow('The URL of the Part 10 object of this DICOM JSON instance is not valid.');
    expect(requests.length).toBe(0);
  });

  it('rejects a failed or an empty answer, and never shows the signed URL', async () => {
    const source = createJSONSource();
    const signed = 'https://bucket.example.com/rt.dcm?X-Amz-Signature=top-secret';
    const instance = { url: `dicomweb:${signed}` };

    answers[signed] = { status: 403 };
    const refused = await source.retrieve.part10({ instance }).catch(error => error);
    answers[signed] = { bytes: [] };
    const empty = await source.retrieve.part10({ instance }).catch(error => error);

    expect(refused.message).toBe(
      'The Part 10 object of this DICOM JSON instance could not be retrieved (403).'
    );
    expect(empty.message).toBe('The Part 10 object of this DICOM JSON instance is empty.');
    [refused, empty].forEach(error => expect(String(error.stack)).not.toContain('top-secret'));
  });

  it('fetches nothing for a signal that has aborted, and stops a fetch whose signal aborts', async () => {
    const source = createJSONSource();
    const instance = { url: 'dicomweb:https://files.example.com/rt.dcm' };
    const aborted = new AbortController();
    aborted.abort();

    await expect(
      source.retrieve.part10({ instance, signal: aborted.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests.length).toBe(0);

    const controller = new AbortController();
    const pending = source.retrieve.part10({ instance, signal: controller.signal });
    expect(requests).toHaveLength(1);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests[0].init.signal.aborted).toBe(true);
  });
});

describe('retrieve.series.metadata of the DICOM JSON data source', () => {
  let uid = 0;

  /** A data source with the manifest of a study of two series. */
  async function sourceWithManifest({ source = createJSONSource(), studyUID = undefined } = {}) {
    uid += 1;
    const StudyInstanceUID = studyUID ?? `1.2.826.0.1.3680043.12.${uid}`;
    const series = [1, 2].map(number => `${StudyInstanceUID}.${number}`);
    const manifestUrl = `${ORIGIN}/manifests/${uid}.json`;
    answers[manifestUrl] = {
      json: {
        studies: [
          {
            StudyInstanceUID,
            StudyDescription: manifestUrl,
            series: series.map((SeriesInstanceUID, index) => ({
              SeriesInstanceUID,
              Modality: 'CT',
              SeriesNumber: index + 1,
              instances: [
                {
                  url: `dicomweb:https://files.example.com/${SeriesInstanceUID}.dcm`,
                  metadata: {
                    StudyInstanceUID,
                    SeriesInstanceUID,
                    SOPInstanceUID: `${SeriesInstanceUID}.1`,
                    Modality: 'CT',
                  },
                },
              ],
            })),
          },
        ],
      },
    };
    await source.initialize({ url: manifestUrl });
    return { source, StudyInstanceUID, series, manifestUrl };
  }

  it('looks up a repeated study UID in the selected manifest, including on a cache hit', async () => {
    const { source, StudyInstanceUID, manifestUrl } = await sourceWithManifest();
    const lookup = async () =>
      (await source.query.studies.search({ studyInstanceUid: StudyInstanceUID })).map(
        result => result.description
      );
    const second = await sourceWithManifest({ source, studyUID: StudyInstanceUID });
    expect(await lookup()).toEqual([second.manifestUrl]);
    await source.initialize({ url: manifestUrl });
    expect(await lookup()).toEqual([manifestUrl]);
  });

  /** Records the store events of the study. */
  function recordEvents(StudyInstanceUID) {
    const events = [];
    const subscriptions = [EVENTS.SERIES_ADDED, EVENTS.INSTANCES_ADDED].map(name =>
      DicomMetadataStore.subscribe(name, event => {
        if (event.StudyInstanceUID === StudyInstanceUID) {
          events.push([name, event.SeriesInstanceUID ?? event.seriesSummaryMetadata.length]);
        }
      })
    );
    return { events, stop: () => subscriptions.forEach(({ unsubscribe }) => unsubscribe()) };
  }

  it('with returnPromises, adds the series first, and the instances of a series when its request starts, once', async () => {
    const { source, StudyInstanceUID, series } = await sourceWithManifest();
    const recorder = recordEvents(StudyInstanceUID);

    // As the mode route asks, with no series filter.
    const seriesRequests = await source.retrieve.series.metadata({
      StudyInstanceUID,
      returnPromises: true,
    });

    expect(recorder.events).toEqual([[EVENTS.SERIES_ADDED, 2]]);
    expect(seriesRequests.map(({ metadata }) => metadata.SeriesInstanceUID)).toEqual(series);
    expect(DicomMetadataStore.getSeries(StudyInstanceUID, series[0]).instances).toEqual([]);

    const delivery = seriesRequests[0].start();
    expect(seriesRequests[0].start()).toBe(delivery);
    await delivery;
    expect(recorder.events.slice(1)).toEqual([[EVENTS.INSTANCES_ADDED, series[0]]]);
    expect(DicomMetadataStore.getStudy(StudyInstanceUID).isLoaded).toBe(false);

    await seriesRequests[1].start();
    expect(recorder.events.slice(1)).toEqual(
      series.map(SeriesInstanceUID => [EVENTS.INSTANCES_ADDED, SeriesInstanceUID])
    );
    expect(DicomMetadataStore.getStudy(StudyInstanceUID).isLoaded).toBe(true);
    recorder.stop();
  });

  it('reports a failed instance delivery to the direct caller', async () => {
    const { source, StudyInstanceUID } = await sourceWithManifest();
    const failure = new Error('Failed to add instance');
    const add = jest.spyOn(DicomMetadataStore, 'addInstances').mockImplementationOnce(() => {
      throw failure;
    });
    try {
      await expect(source.retrieve.series.metadata({ StudyInstanceUID })).rejects.toBe(failure);
    } finally {
      add.mockRestore();
    }
  });

  it('without returnPromises, adds every instance before it returns', async () => {
    const { source, StudyInstanceUID, series } = await sourceWithManifest();
    const recorder = recordEvents(StudyInstanceUID);

    // As the study browser asks: no filters.
    await expect(
      source.retrieve.series.metadata({ StudyInstanceUID, madeInClient: true })
    ).resolves.toBeUndefined();

    expect(recorder.events).toEqual([
      [EVENTS.SERIES_ADDED, 2],
      ...series.map(SeriesInstanceUID => [EVENTS.INSTANCES_ADDED, SeriesInstanceUID]),
    ]);
    expect(DicomMetadataStore.getStudy(StudyInstanceUID).isLoaded).toBe(true);
    recorder.stop();
  });
});
