import { runInNewContext } from 'vm';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import { createDicomWebApi } from './index';
import StaticWadoClient from './utils/StaticWadoClient';

// The codec entry points of the image loader do not resolve under jest.
jest.mock('@cornerstonejs/dicom-image-loader', () => ({
  __esModule: true,
  default: { prefetchPart10Instance: jest.fn() },
}));

const prefetchPart10Instance = dicomImageLoader.prefetchPart10Instance as jest.Mock;

const WADO_ROOT = 'https://pacs.example/wado';
const instance = { StudyInstanceUID: '1.2', SeriesInstanceUID: '3.4', SOPInstanceUID: '5.6' };
const uids = { studyInstanceUID: '1.2', seriesInstanceUID: '3.4', sopInstanceUID: '5.6' };

let token = 'Bearer at initialize';

function initDataSource(config: Record<string, unknown> = {}) {
  const dataSource = createDicomWebApi(
    { name: 'dicomweb', wadoRoot: WADO_ROOT, qidoRoot: 'https://pacs.example/qido', ...config },
    {
      services: {
        userAuthenticationService: { getAuthorizationHeader: () => ({ Authorization: token }) },
      },
    }
  );
  dataSource.initialize({ params: {}, query: new URLSearchParams() });
  return { dataSource, client: dataSource.retrieve.getWadoDicomWebClient() };
}

const bytesOf = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer));

/** A buffer that holds `bytes` between other bytes. */
const inside = (bytes: number[], before: number, after: number) =>
  new Uint8Array([...Array(before).fill(0xff), ...bytes, ...Array(after).fill(0xff)]).buffer;

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** A transport stand-in: records each request and answers when told to. */
class FakeXHR {
  static sent: FakeXHR[] = [];
  method = '';
  url = '';
  headers: [string, string][] = [];
  readyState = 0;
  status = 0;
  response: unknown = null;
  responseType = '';
  contentType = '';
  onreadystatechange?: () => void;

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers.push([name, value]);
  }
  getResponseHeader(name: string) {
    return name.toLowerCase() === 'content-type' ? this.contentType : null;
  }
  send() {
    FakeXHR.sent.push(this);
  }
  reply(contentType: string, body: ArrayBuffer) {
    this.readyState = 4;
    this.status = 200;
    this.contentType = contentType;
    this.response = body;
    this.onreadystatechange?.();
  }
}

/** One part, as a multipart/related response holds it. */
function multipart(payload: number[]): ArrayBuffer {
  const encoder = new TextEncoder();
  const head = encoder.encode('--BOUNDARY\r\nContent-Type: application/dicom\r\n\r\n');
  const tail = encoder.encode('\r\n--BOUNDARY--');
  const body = new Uint8Array(head.length + payload.length + tail.length);
  body.set(head);
  body.set(payload, head.length);
  body.set(tail, head.length + payload.length);
  return body.buffer;
}

describe('DicomWebDataSource retrieve.part10', () => {
  const realXHR = globalThis.XMLHttpRequest;

  beforeEach(() => {
    token = 'Bearer at initialize';
    FakeXHR.sent = [];
    globalThis.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;
    prefetchPart10Instance.mockReset();
  });

  afterEach(() => {
    globalThis.XMLHttpRequest = realXHR;
    jest.restoreAllMocks();
  });

  describe('the request', () => {
    it.each([false, true])(
      'goes to wadoRoot through the configured client with the current token only (staticWado: %s)',
      async staticWado => {
        const { dataSource, client } = initDataSource({ staticWado });
        expect(client instanceof StaticWadoClient).toBe(staticWado);
        // An earlier request left its headers on the shared client.
        client.headers = { Authorization: 'Bearer stale', Accept: 'application/dicom+json' };
        token = 'Bearer current';
        const body = new Uint8Array([1, 2, 3, 4]).buffer;

        const part10 = dataSource.retrieve.part10({
          // Roots and URLs on the instance are not trusted.
          instance: {
            ...instance,
            wadoRoot: 'https://other.example/wado',
            url: 'dicomweb:https://other.example/instance',
            imageId: 'wadors:https://other.example/studies/1.2',
          },
        });
        // Handled at once, so an early rejection fails the checks below, not the run.
        part10.catch(() => undefined);
        expect(FakeXHR.sent).toHaveLength(1);
        const [request] = FakeXHR.sent;
        request.reply('application/dicom', body);

        await expect(part10).resolves.toBe(body);
        expect(request.method).toBe('get');
        expect(request.url).toBe(`${WADO_ROOT}/studies/1.2/series/3.4/instances/5.6`);
        expect(request.headers).toEqual([
          ['Accept', expect.stringMatching(/^multipart\/related; type="?application\/dicom"?/)],
          ['Authorization', 'Bearer current'],
        ]);
      }
    );

    it('gives exactly the bytes of the part of a multipart response', async () => {
      const { dataSource } = initDataSource();

      const part10 = dataSource.retrieve.part10({ instance });
      part10.catch(() => undefined);
      expect(FakeXHR.sent).toHaveLength(1);
      FakeXHR.sent[0].reply(
        'multipart/related; type="application/dicom"; boundary=BOUNDARY',
        multipart([7, 8, 9])
      );

      expect(bytesOf(await part10)).toEqual([7, 8, 9]);
    });

    it('reads the SOP instance UID from SopInstanceUID when SOPInstanceUID is not set', async () => {
      const { dataSource, client } = initDataSource();
      client.retrieveInstance = jest.fn().mockResolvedValue(new ArrayBuffer(4));
      const { SOPInstanceUID, ...rest } = instance;

      await dataSource.retrieve.part10({ instance: { ...rest, SopInstanceUID: SOPInstanceUID } });
      await dataSource.retrieve.part10({ instance: { ...instance, SopInstanceUID: '9.9' } });

      expect(client.retrieveInstance.mock.calls).toEqual([[uids], [uids]]);
    });

    it('rejects when the data source is not initialized', async () => {
      const dataSource = createDicomWebApi({ name: 'dicomweb', wadoRoot: WADO_ROOT }, {
        services: { userAuthenticationService: { getAuthorizationHeader: () => ({}) } },
      } as never);

      await expect(dataSource.retrieve.part10({ instance })).rejects.toThrow(/not initialized/);
    });

    it.each([
      ['a call without a request', undefined, /needs the instance/],
      ['a request without an instance', {}, /needs the instance/],
      ['a null instance', { instance: null }, /needs the instance/],
      [
        'a missing StudyInstanceUID',
        { instance: { ...instance, StudyInstanceUID: undefined } },
        /no StudyInstanceUID/,
      ],
      [
        'an empty SeriesInstanceUID',
        { instance: { ...instance, SeriesInstanceUID: '' } },
        /no SeriesInstanceUID/,
      ],
      [
        'an empty SOPInstanceUID',
        { instance: { ...instance, SOPInstanceUID: '' } },
        /no SOPInstanceUID/,
      ],
      [
        'a UID with a path',
        { instance: { ...instance, StudyInstanceUID: '1.2/../../x' } },
        /StudyInstanceUID .* not a valid UID/,
      ],
      [
        'a dot-segment UID',
        { instance: { ...instance, SeriesInstanceUID: '..' } },
        /SeriesInstanceUID .* not a valid UID/,
      ],
      [
        'a UID with a query',
        { instance: { ...instance, SOPInstanceUID: '5.6?x=1' } },
        /SOPInstanceUID .* not a valid UID/,
      ],
      [
        'a UID with a fragment',
        { instance: { ...instance, SOPInstanceUID: '5.6#x' } },
        /not a valid UID/,
      ],
      [
        'a UID with an escape',
        { instance: { ...instance, SOPInstanceUID: '5.6%2F7' } },
        /not a valid UID/,
      ],
      [
        'a UID with a space',
        { instance: { ...instance, SOPInstanceUID: '5.6 ' } },
        /not a valid UID/,
      ],
      ['a number UID', { instance: { ...instance, SOPInstanceUID: 56 } }, /not a valid UID/],
      ['an array UID', { instance: { ...instance, SOPInstanceUID: ['5.6'] } }, /not a valid UID/],
    ])('rejects %s and sends nothing', async (_, request, error) => {
      const { dataSource, client } = initDataSource();
      const headers = client.headers;
      client.retrieveInstance = jest.fn();

      await expect(dataSource.retrieve.part10(request)).rejects.toThrow(error);
      expect(client.retrieveInstance).not.toHaveBeenCalled();
      expect(client.headers).toBe(headers);
    });

    it('rejects an error the client throws at once', async () => {
      const { dataSource, client } = initDataSource();
      client.retrieveInstance = () => {
        throw new Error('Media type is not supported');
      };

      await expect(dataSource.retrieve.part10({ instance })).rejects.toThrow(/not supported/);
    });
  });

  describe('the response', () => {
    it.each([
      ['an ArrayBuffer', () => new Uint8Array([1, 2, 3]).buffer],
      [
        'an ArrayBuffer of another realm',
        () => runInNewContext('new Uint8Array([1, 2, 3]).buffer'),
      ],
      ['the first part of an array', () => [new Uint8Array([1, 2, 3]).buffer, new ArrayBuffer(8)]],
      ['a Uint8Array within a larger buffer', () => new Uint8Array(inside([1, 2, 3], 2, 5), 2, 3)],
      ['a DataView within a larger buffer', () => new DataView(inside([1, 2, 3], 1, 1), 1, 3)],
      ['a first part that is a view', () => [new Uint8Array(inside([1, 2, 3], 4, 0), 4)]],
    ])('gives exactly the Part 10 bytes of %s', async (_, response) => {
      const { dataSource, client } = initDataSource();
      client.retrieveInstance = jest.fn().mockResolvedValue(response());

      const buffer = await dataSource.retrieve.part10({ instance });

      expect(Object.prototype.toString.call(buffer)).toBe('[object ArrayBuffer]');
      expect(bytesOf(buffer)).toEqual([1, 2, 3]);
    });

    it.each([
      ['an undefined response', undefined, /no Part 10 data/],
      ['a null response', null, /no Part 10 data/],
      ['a response without parts', [], /no Part 10 data/],
      ['an empty buffer', new ArrayBuffer(0), /empty Part 10/],
      ['an empty first part', [new ArrayBuffer(0), new ArrayBuffer(4)], /empty Part 10/],
      ['an empty view', new Uint8Array(new ArrayBuffer(8), 8, 0), /empty Part 10/],
      ['a text response', 'DICM', /not Part 10 bytes \(String\)/],
      ['a lookalike object', { byteLength: 4 }, /not Part 10 bytes \(Object\)/],
      ['nested parts', [[new ArrayBuffer(4)]], /not Part 10 bytes \(Array\)/],
    ])('rejects %s', async (_, response, error) => {
      const { dataSource, client } = initDataSource();
      client.retrieveInstance = jest.fn().mockResolvedValue(response);

      await expect(dataSource.retrieve.part10({ instance })).rejects.toThrow(error);
    });
  });

  describe('abort', () => {
    it('rejects with the reason of an aborted signal before any request', async () => {
      const { dataSource, client } = initDataSource();
      const headers = client.headers;
      client.retrieveInstance = jest.fn();
      const aborted = new AbortController();
      aborted.abort();
      const reason = new Error('closed');
      const withReason = new AbortController();
      withReason.abort(reason);

      await expect(
        dataSource.retrieve.part10({ instance, signal: aborted.signal })
      ).rejects.toMatchObject({ name: 'AbortError' });
      await expect(
        dataSource.retrieve.part10({ instance, signal: withReason.signal })
      ).rejects.toBe(reason);
      expect(client.retrieveInstance).not.toHaveBeenCalled();
      expect(client.headers).toBe(headers);
    });

    it.each(['answers', 'fails'])(
      'rejects at once during the request and ignores a transport that %s later',
      async outcome => {
        const { dataSource, client } = initDataSource();
        let transport: { resolve: (value: unknown) => void; reject: (error: unknown) => void };
        client.retrieveInstance = jest.fn(
          () => new Promise((resolve, reject) => (transport = { resolve, reject }))
        );
        const controller = new AbortController();

        const part10 = dataSource.retrieve.part10({ instance, signal: controller.signal });
        controller.abort();

        await expect(part10).rejects.toMatchObject({ name: 'AbortError' });
        // A late answer is not read; a late failure is not unhandled.
        const read = jest.fn(() => new ArrayBuffer(4));
        const response: unknown[] = [];
        Object.defineProperty(response, 0, { get: read });
        if (outcome === 'answers') {
          transport.resolve(response);
        } else {
          transport.reject(new Error('request failed'));
        }
        await flush();
        expect(read).not.toHaveBeenCalled();
      }
    );

    it('rejects when the signal aborts after the response but before the caller resumes', async () => {
      const { dataSource, client } = initDataSource();
      let answer: (value: unknown) => void;
      client.retrieveInstance = jest.fn(() => new Promise(resolve => (answer = resolve)));
      const controller = new AbortController();

      const part10 = dataSource.retrieve.part10({ instance, signal: controller.signal });
      part10.catch(() => undefined);
      expect(client.retrieveInstance).toHaveBeenCalledTimes(1);
      answer(new ArrayBuffer(4));
      queueMicrotask(() => controller.abort());

      await expect(part10).rejects.toMatchObject({ name: 'AbortError' });
    });
  });

  describe('prefetchInstanceFrames', () => {
    const imageId =
      'wadors:https://pacs.example/wado/studies/1.2/series/3.4/instances/5.6/frames/1';

    it('registers exactly the bytes that part10 gives when Cornerstone asks for them', async () => {
      const { dataSource, client } = initDataSource();
      token = 'Bearer current';
      client.retrieveInstance = jest.fn(function () {
        this.sentWith = this.headers;
        return Promise.resolve(new Uint8Array(inside([1, 2, 3], 1, 4), 1, 3));
      });
      let registered: ArrayBuffer;
      prefetchPart10Instance.mockImplementation(async (_, resolve) => {
        registered = await resolve();
      });

      const prefetch = dataSource.retrieve.prefetchInstanceFrames({ instance, imageId });

      await expect(prefetch.done).resolves.toBe(true);
      expect(prefetchPart10Instance).toHaveBeenCalledWith(imageId, expect.any(Function));
      expect(client.retrieveInstance).toHaveBeenCalledWith(uids);
      expect(client.sentWith).toEqual({ Authorization: 'Bearer current' });
      expect(bytesOf(registered)).toEqual([1, 2, 3]);
    });

    it('starts no request when Cornerstone already has the instance', async () => {
      const { dataSource, client } = initDataSource();
      client.retrieveInstance = jest.fn();
      prefetchPart10Instance.mockResolvedValue(undefined);

      const prefetch = dataSource.retrieve.prefetchInstanceFrames({ instance, imageId });

      await expect(prefetch.done).resolves.toBe(true);
      expect(client.retrieveInstance).not.toHaveBeenCalled();
    });

    it.each([
      ['the loadMultiframeAsPart10: false opt-out', { loadMultiframeAsPart10: false }, instance],
      ['an instance without a SOP instance UID', {}, { ...instance, SOPInstanceUID: undefined }],
      ['no instance', {}, undefined],
    ])('does nothing for %s', async (_, config, target) => {
      const { dataSource } = initDataSource(config);

      const prefetch = dataSource.retrieve.prefetchInstanceFrames({ instance: target, imageId });

      await expect(prefetch.done).resolves.toBe(false);
      expect(prefetchPart10Instance).not.toHaveBeenCalled();
    });

    it('cancel aborts the request and settles done to false at once', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { dataSource, client } = initDataSource();
      let answer: (value: unknown) => void;
      client.retrieveInstance = jest.fn(() => new Promise(resolve => (answer = resolve)));
      let asked: Promise<unknown>;
      prefetchPart10Instance.mockImplementation((_, resolve) => {
        asked = resolve();
        return asked;
      });

      const prefetch = dataSource.retrieve.prefetchInstanceFrames({ instance, imageId });
      prefetch.cancel();

      await expect(prefetch.done).resolves.toBe(false);
      // Cornerstone gets the abort, so it registers nothing.
      await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
      answer(new ArrayBuffer(4));
      await flush();
      expect(warn).not.toHaveBeenCalled();
    });

    it('settles done to false for a cancel that comes as the prefetch finishes', async () => {
      const { dataSource } = initDataSource();
      prefetchPart10Instance.mockResolvedValue(undefined);

      const prefetch = dataSource.retrieve.prefetchInstanceFrames({ instance, imageId });
      queueMicrotask(() => prefetch.cancel());

      await expect(prefetch.done).resolves.toBe(false);
    });

    it('cancel settles done at once while another caller fetches the instance', async () => {
      const { dataSource } = initDataSource();
      prefetchPart10Instance.mockReturnValue(new Promise(() => undefined));

      const prefetch = dataSource.retrieve.prefetchInstanceFrames({ instance, imageId });
      prefetch.cancel();

      await expect(prefetch.done).resolves.toBe(false);
    });

    it('falls back with a warning when the retrieve fails', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { dataSource, client } = initDataSource();
      client.retrieveInstance = jest.fn().mockRejectedValue(new Error('request failed'));
      prefetchPart10Instance.mockImplementation((_, resolve) => resolve());

      const prefetch = dataSource.retrieve.prefetchInstanceFrames({ instance, imageId });

      await expect(prefetch.done).resolves.toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/falling back to per-frame loads/);
    });
  });
});
