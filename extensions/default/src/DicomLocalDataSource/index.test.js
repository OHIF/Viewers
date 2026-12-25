import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import { DicomMetadataStore } from '@ohif/core';
import { createDicomLocalApi } from './index';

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
  return { __esModule: true, default: { wadouri }, wadouri };
});

const { fileManager } = dicomImageLoader.wadouri;
const { EVENTS } = DicomMetadataStore;

let uid = 0;
const newStudyUID = () => `1.2.826.0.1.3680043.11.${++uid}`;

/**
 * Opens a file as the local file loader does: the file manager gives it an image id,
 * which becomes the `url` of its instance.
 *
 * @param {BlobPart} bytes
 * @param {{ StudyInstanceUID?: string, SeriesInstanceUID?: string, name?: string }} [options]
 */
function openFile(bytes, { StudyInstanceUID = newStudyUID(), SeriesInstanceUID, name } = {}) {
  const series = SeriesInstanceUID ?? `${StudyInstanceUID}.${++uid}`;
  const SOPInstanceUID = `${series}.1`;
  const url = fileManager.add(new File([bytes], name ?? `${SOPInstanceUID}.dcm`));
  DicomMetadataStore.addInstance({
    StudyInstanceUID,
    SeriesInstanceUID: series,
    SOPInstanceUID,
    Modality: 'RTSTRUCT',
    SeriesNumber: 1,
    url,
  });
  return DicomMetadataStore.getInstance(StudyInstanceUID, series, SOPInstanceUID);
}

const bytesOf = buffer => Array.from(new Uint8Array(buffer));

/** Records the store events of `names`. */
function recordEvents(...names) {
  const events = [];
  const subscriptions = names.map(name =>
    DicomMetadataStore.subscribe(name, event => events.push({ name, ...event }))
  );
  return { events, stop: () => subscriptions.forEach(({ unsubscribe }) => unsubscribe()) };
}

afterEach(() => {
  fileManager.purge();
  jest.restoreAllMocks();
});

describe('retrieve.part10 of the local data source', () => {
  const local = createDicomLocalApi({ name: 'dicomlocal' });

  it('reads the bytes of the file of the instance with the file reader of the image loader', async () => {
    const instance = openFile(new Uint8Array([1, 2, 3, 4]));
    const loadFileRequest = jest.spyOn(dicomImageLoader.wadouri, 'loadFileRequest');

    const buffer = await local.retrieve.part10({ instance });

    expect(bytesOf(buffer)).toEqual([1, 2, 3, 4]);
    expect(loadFileRequest).toHaveBeenCalledWith(instance.url);
  });

  it.each(['?frame=2', '&frame=2'])(
    'reads the file of a frame image id %s without its frame selector',
    async selector => {
      const { url } = openFile(new Uint8Array([5, 6]));
      const loadFileRequest = jest.spyOn(dicomImageLoader.wadouri, 'loadFileRequest');

      // An instance object that knows only the image id of a frame.
      const buffer = await local.retrieve.part10({ instance: { imageId: `${url}${selector}` } });

      expect(bytesOf(buffer)).toEqual([5, 6]);
      expect(loadFileRequest).toHaveBeenCalledWith(url);
    }
  );

  it('rejects an instance that is not a local file, and reads nothing', async () => {
    const loadFileRequest = jest.spyOn(dicomImageLoader.wadouri, 'loadFileRequest');

    for (const instance of [
      { url: 'dicomweb:https://files.example.com/rt.dcm' },
      { imageId: 'wadors:https://pacs.example.com/studies/1/series/2/instances/3/frames/1' },
      undefined,
    ]) {
      await expect(local.retrieve.part10({ instance })).rejects.toThrow(
        'The local data source reads only the instances of opened files.'
      );
    }
    // A file image id without a file index names no file.
    for (const url of ['dicomfile:', 'dicomfile:x']) {
      await expect(local.retrieve.part10({ instance: { url } })).rejects.toThrow('is not open');
    }
    expect(loadFileRequest).not.toHaveBeenCalled();
  });

  it('rejects a file that is no longer open, and an empty file', async () => {
    const closed = openFile(new Uint8Array([1]));
    fileManager.remove(Number(closed.url.slice('dicomfile:'.length)));
    const empty = openFile(new Uint8Array(0));

    await expect(local.retrieve.part10({ instance: closed })).rejects.toThrow(
      `The file of the local image id "${closed.url}" is not open.`
    );
    await expect(local.retrieve.part10({ instance: empty })).rejects.toThrow(
      `The file of the local image id "${empty.url}" is empty.`
    );
  });

  it('reads nothing for a signal that has aborted', async () => {
    const instance = openFile(new Uint8Array([1]));
    const read = jest.spyOn(FileReader.prototype, 'readAsArrayBuffer');
    const controller = new AbortController();
    controller.abort();

    await expect(
      local.retrieve.part10({ instance, signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects when the signal aborts during the read; the read goes on and ends', async () => {
    const instance = openFile(new Uint8Array([7, 8]));
    // As the browser tests hold the read of a picked file.
    const readAsArrayBuffer = FileReader.prototype.readAsArrayBuffer;
    let release = () => {};
    const ended = new Promise(resolve => {
      jest.spyOn(FileReader.prototype, 'readAsArrayBuffer').mockImplementation(function (blob) {
        this.addEventListener('loadend', resolve, { once: true });
        release = () => readAsArrayBuffer.call(this, blob);
      });
    });
    const controller = new AbortController();

    const reading = local.retrieve.part10({ instance, signal: controller.signal });
    controller.abort();

    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    // Nothing stops the read of the file: it ends, and its bytes are dropped.
    release();
    await ended;
  });
});

describe('retrieve.series.metadata of the local data source', () => {
  const local = createDicomLocalApi({ name: 'dicomlocal' });

  it('keeps a local file available without replacing an archive copy with identical UIDs', async () => {
    const file = openFile(new Uint8Array([1]));
    const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = file;
    const current = () =>
      DicomMetadataStore.getInstance(StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID);
    DicomMetadataStore.endSession();
    const remote = {
      StudyInstanceUID,
      SeriesInstanceUID,
      SOPInstanceUID,
      Modality: 'CT',
      imageId: 'wadors:https://a.example/frames/1',
    };
    DicomMetadataStore.addInstances([remote]);
    expect(current()).toBe(remote);
    DicomMetadataStore.endSession();
    expect(await local.query.studies.search({})).toContainEqual(
      expect.objectContaining({ studyInstanceUid: StudyInstanceUID, modalities: 'RTSTRUCT' })
    );
    await local.retrieve.series.metadata({ StudyInstanceUID });
    expect(current()).toBe(file);
  });

  it('lists only opened files, even if the store also holds remote studies and series', async () => {
    const { StudyInstanceUID } = studyWithAnotherSource();
    const remoteStudy = newStudyUID();
    DicomMetadataStore.addInstances([
      {
        StudyInstanceUID: remoteStudy,
        SeriesInstanceUID: 'remote',
        SOPInstanceUID: 'remote.1',
        Modality: 'CT',
      },
    ]);
    const studies = await local.query.studies.search({});
    expect(studies.find(row => row.studyInstanceUid === remoteStudy)).toBeUndefined();
    expect(studies.find(row => row.studyInstanceUid === StudyInstanceUID)?.instances).toBe(2);
    expect(await local.query.series.search(StudyInstanceUID)).toHaveLength(2);
    expect(
      local.getStudyInstanceUIDs({
        params: { StudyInstanceUIDs: [StudyInstanceUID, remoteStudy] },
        query: new URLSearchParams(),
      })
    ).toEqual([StudyInstanceUID]);
  });

  /** A study with two series of opened files and a series of another data source. */
  function studyWithAnotherSource() {
    const StudyInstanceUID = newStudyUID();
    const first = openFile(new Uint8Array([1]), { StudyInstanceUID });
    const second = openFile(new Uint8Array([2]), { StudyInstanceUID });
    const remote = {
      StudyInstanceUID,
      SeriesInstanceUID: `${StudyInstanceUID}.900`,
      SOPInstanceUID: `${StudyInstanceUID}.900.1`,
      Modality: 'CT',
    };
    DicomMetadataStore.addInstances([remote]);
    const remoteImageId = `wadors:https://pacs.example.com/studies/${StudyInstanceUID}/frames/1`;
    Object.defineProperty(remote, 'imageId', { value: remoteImageId, enumerable: false });
    return { StudyInstanceUID, first, second, remote, remoteImageId };
  }

  it('gives a request for each series of opened files, whose start announces its instances once', async () => {
    const { StudyInstanceUID, first, second, remote, remoteImageId } = studyWithAnotherSource();
    const recorder = recordEvents(EVENTS.SERIES_ADDED, EVENTS.INSTANCES_ADDED);

    const requests = await local.retrieve.series.metadata({
      StudyInstanceUID,
      returnPromises: true,
    });

    // The series first, as before; no instances yet.
    expect(recorder.events).toEqual([
      { name: EVENTS.SERIES_ADDED, StudyInstanceUID, madeInClient: false },
    ]);
    expect(requests.map(({ metadata }) => metadata)).toEqual(
      [first, second].map(({ SeriesInstanceUID }) => ({
        StudyInstanceUID,
        SeriesInstanceUID,
        Modality: 'RTSTRUCT',
        SeriesNumber: 1,
        SeriesDescription: undefined,
      }))
    );

    const delivery = requests[0].start();
    expect(requests[0].start()).toBe(delivery);
    await delivery;

    expect(recorder.events.slice(1)).toEqual([
      {
        name: EVENTS.INSTANCES_ADDED,
        StudyInstanceUID,
        SeriesInstanceUID: first.SeriesInstanceUID,
        madeInClient: false,
      },
    ]);
    expect(first.imageId).toBe(first.url);
    expect(Object.keys(first)).not.toContain('url');
    expect(second.imageId).toBeUndefined();
    // The series of another data source keeps its instances as they are.
    expect(remote.imageId).toBe(remoteImageId);
    recorder.stop();
  });

  it('reports a failure indexing a local file to the direct caller', async () => {
    const { StudyInstanceUID, first } = studyWithAnotherSource();
    Object.freeze(first);
    await expect(
      local.retrieve.series.metadata({ StudyInstanceUID, madeInClient: true })
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('announces the instances of the opened files before it returns, without returnPromises', async () => {
    const { StudyInstanceUID, first, second, remote, remoteImageId } = studyWithAnotherSource();
    const recorder = recordEvents(EVENTS.INSTANCES_ADDED);

    // As the study browser asks.
    await expect(
      local.retrieve.series.metadata({ StudyInstanceUID, madeInClient: true })
    ).resolves.toBeUndefined();

    expect(
      recorder.events.map(({ SeriesInstanceUID, madeInClient }) => [
        SeriesInstanceUID,
        madeInClient,
      ])
    ).toEqual([
      [first.SeriesInstanceUID, true],
      [second.SeriesInstanceUID, true],
    ]);
    expect(remote.imageId).toBe(remoteImageId);
    recorder.stop();
  });
});
