/**
 * One DICOM file upload: the file check reads the byte length of the file it
 * reads, every way a request ends removes its listeners and settles the load
 * with the right status, and a cancel ends the upload at once: a file read
 * after it, or a request sent after it, never goes out.
 *
 * The file, its read, the store and the XMLHttpRequest are local stand-ins.
 * The stand-in request fires its events in the order of the XMLHttpRequest
 * standard, and the stand-in store opens, sends and settles the request as
 * dicomweb-client does. No file data or server is used.
 */
import DicomFileUploader, {
  DicomFileUploaderProgressEvent,
  EVENTS,
  UploadStatus,
} from './DicomFileUploader';

// The image loader's file list. The uploader must leave it alone: a file added
// there stays for the session, and the uploader has no use for its id.
const mockAddFile = jest.fn();
const mockRemoveFile = jest.fn();
const mockPurgeFiles = jest.fn();
const mockLoadFileRequest = jest.fn();

jest.mock('@cornerstonejs/dicom-image-loader', () => ({
  __esModule: true,
  default: {
    wadouri: {
      fileManager: {
        add: (...args) => mockAddFile(...args),
        remove: (...args) => mockRemoveFile(...args),
        purge: (...args) => mockPurgeFiles(...args),
      },
      loadFileRequest: (...args) => mockLoadFileRequest(...args),
    },
  },
}));
jest.mock('@ohif/core', () => ({
  PubSubService: jest.requireActual(
    '../../../../platform/core/src/services/_shared/pubSubServiceInterface'
  ).PubSubService,
}));

/** An event target that counts the listeners on it. */
class CountedTarget extends EventTarget {
  private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ): void {
    if (listener) {
      const listeners = this.listeners.get(type) ?? new Set();
      listeners.add(listener);
      this.listeners.set(type, listeners);
    }
    super.addEventListener(type, listener, options);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions
  ): void {
    this.listeners.get(type)?.delete(listener);
    super.removeEventListener(type, listener, options);
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((count, listeners) => count + listeners.size, 0);
  }
}

class FakeRequest extends CountedTarget {
  static made: FakeRequest[] = [];

  upload = new CountedTarget();
  readyState = 0;
  status = 0;
  onreadystatechange: (() => void) | null = null;
  /** Whether the request went out to the server. */
  wentOut = false;
  private sendFlag = false;
  private bodySent = false;

  // XMLHttpRequest.abort() ends a request only after send() and before it is done.
  abort = jest.fn(() => {
    if (this.sendFlag && this.readyState !== 4) {
      this.end('abort');
    }
  });

  constructor() {
    super();
    FakeRequest.made.push(this);
  }

  open() {
    this.readyState = 1;
    this.sendFlag = false;
  }

  /** As the standard: a request aborted at loadstart returns without going out. */
  send() {
    this.sendFlag = true;
    this.dispatchEvent(new ProgressEvent('loadstart'));
    if (this.readyState !== 1 || !this.sendFlag) {
      return;
    }
    this.wentOut = true;
  }

  /** Part of the body is sent. */
  sendBody(loaded: number, total: number) {
    this.upload.dispatchEvent(
      new ProgressEvent('progress', { lengthComputable: true, loaded, total })
    );
  }

  /** The last byte of the body is sent: the upload object fires no more events. */
  finishBody() {
    if (this.bodySent) {
      return;
    }
    this.bodySent = true;
    this.upload.dispatchEvent(new ProgressEvent('load'));
    this.upload.dispatchEvent(new ProgressEvent('loadend'));
  }

  /** The server replies with an HTTP status. */
  reply(status: number) {
    this.finishBody();
    this.readyState = 4;
    this.status = status;
    this.sendFlag = false;
    this.onreadystatechange?.();
    this.dispatchEvent(new ProgressEvent('load'));
    this.dispatchEvent(new ProgressEvent('loadend'));
  }

  /** The request ends without a reply: the standard's request error steps. */
  end(event: 'abort' | 'error' | 'timeout') {
    this.readyState = 4;
    this.status = 0;
    this.sendFlag = false;
    this.onreadystatechange?.();
    if (!this.bodySent) {
      this.bodySent = true;
      this.upload.dispatchEvent(new ProgressEvent(event));
      this.upload.dispatchEvent(new ProgressEvent('loadend'));
    }
    this.dispatchEvent(new ProgressEvent(event));
    this.dispatchEvent(new ProgressEvent('loadend'));
  }
}

/** Opens and sends the request, and settles when it is done, as dicomweb-client does. */
function sendAsDicomWebClient(request: unknown): Promise<void> {
  if (!(request instanceof FakeRequest)) {
    throw new Error('The upload did not use the test request.');
  }
  return new Promise((resolve, reject) => {
    request.open();
    request.onreadystatechange = () => {
      if (request.readyState !== 4) {
        return;
      }
      if (request.status === 200) {
        resolve();
        return;
      }
      reject(Object.assign(new Error('request failed'), { status: request.status }));
    };
    request.send();
  });
}

const mockStoreDicom = jest.fn((dicomFile: ArrayBuffer, request: XMLHttpRequest) =>
  sendAsDicomWebClient(request)
);
const dataSource = { store: { dicom: mockStoreDicom } };

/** A buffer of the given length, with "DICM" at byte 128 when it fits and is asked for. */
function makeFileBuffer(byteLength: number, withDicm = true): ArrayBuffer {
  const bytes = new Uint8Array(byteLength);
  if (withDicm && byteLength >= 132) {
    bytes.set(
      Array.from('DICM', char => char.charCodeAt(0)),
      128
    );
  }
  return bytes.buffer;
}

/** A file that reads as the given bytes, or as the read the test passes. */
function makeFile(
  fileBuffer: ArrayBuffer,
  read: () => Promise<ArrayBuffer> = () => Promise.resolve(fileBuffer)
) {
  return {
    name: 'image.dcm',
    size: fileBuffer.byteLength,
    arrayBuffer: jest.fn(read),
  };
}

/** A file whose read ends when the test calls `finishRead` or `failRead`. */
function makeFileWithPendingRead() {
  let finishRead: (fileBuffer: ArrayBuffer) => void;
  let failRead: (reason: unknown) => void;
  const read = new Promise<ArrayBuffer>((resolve, reject) => {
    finishRead = resolve;
    failRead = reject;
  });
  const file = makeFile(makeFileBuffer(200), () => read);
  return { file, finishRead: finishRead!, failRead: failRead! };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function listenerCount(request: FakeRequest): number {
  return request.listenerCount() + request.upload.listenerCount();
}

const originalRequest = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest');

beforeEach(() => {
  FakeRequest.made = [];
  mockAddFile.mockReset();
  mockRemoveFile.mockReset();
  mockPurgeFiles.mockReset();
  mockLoadFileRequest.mockReset();
  mockStoreDicom
    .mockReset()
    .mockImplementation((dicomFile, request) => sendAsDicomWebClient(request));
  Object.defineProperty(globalThis, 'XMLHttpRequest', {
    configurable: true,
    writable: true,
    value: FakeRequest,
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, 'XMLHttpRequest', originalRequest);
});

function makeUploader(file: ReturnType<typeof makeFile> = makeFile(makeFileBuffer(200))) {
  return new DicomFileUploader(file as unknown as File, dataSource);
}

/** Starts the load and returns it with the request the store was given. */
async function startUpload(uploader = makeUploader()) {
  const loaded = uploader.load();
  // A store that fails at once rejects the load during the flush below, before
  // the test reads the result. Mark the rejection as handled now.
  loaded.catch(() => undefined);
  await flush();
  expect(FakeRequest.made).toHaveLength(1);
  return { uploader, loaded, request: FakeRequest.made[0] };
}

describe('DicomFileUploader', () => {
  describe('the file and its id', () => {
    it('reads the file itself and adds nothing to the image loader', async () => {
      const fileBuffer = makeFileBuffer(200);
      const file = makeFile(fileBuffer);

      const { loaded, request } = await startUpload(makeUploader(file));
      expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
      expect(mockStoreDicom).toHaveBeenCalledWith(fileBuffer, request);
      request.reply(200);
      await expect(loaded).resolves.toBeUndefined();

      expect(mockAddFile).not.toHaveBeenCalled();
      expect(mockRemoveFile).not.toHaveBeenCalled();
      expect(mockPurgeFiles).not.toHaveBeenCalled();
      expect(mockLoadFileRequest).not.toHaveBeenCalled();
    });

    it('gives each upload its own string id, which its progress events carry', async () => {
      const uploader = makeUploader();
      const other = makeUploader();
      expect(typeof uploader.getFileId()).toBe('string');
      expect(uploader.getFileId()).not.toBe(other.getFileId());

      const events: DicomFileUploaderProgressEvent[] = [];
      uploader.subscribe(EVENTS.PROGRESS, (event: DicomFileUploaderProgressEvent) =>
        events.push(event)
      );
      const { request } = await startUpload(uploader);
      request.sendBody(1, 4);

      expect(events).toEqual([{ fileId: uploader.getFileId(), percentComplete: 25 }]);
    });
  });

  describe('the DICOM file check', () => {
    it('sends a file longer than the preamble and "DICM"', async () => {
      const fileBuffer = makeFileBuffer(133);

      const { loaded, request } = await startUpload(makeUploader(makeFile(fileBuffer)));
      expect(mockStoreDicom).toHaveBeenCalledWith(fileBuffer, request);

      request.reply(200);
      await expect(loaded).resolves.toBeUndefined();
    });

    it.each([
      ['only the preamble and "DICM"', makeFileBuffer(132)],
      ['no "DICM" at byte 128', makeFileBuffer(200, false)],
      ['fewer bytes than the preamble', makeFileBuffer(10)],
      ['no bytes', makeFileBuffer(0)],
    ])('refuses a file with %s without making a request', async (name, fileBuffer) => {
      const uploader = makeUploader(makeFile(fileBuffer));

      await expect(uploader.load()).rejects.toMatchObject({
        status: UploadStatus.Failed,
        message: 'Not a valid DICOM file.',
      });
      expect(uploader.getStatus()).toBe(UploadStatus.Failed);
      expect(mockStoreDicom).not.toHaveBeenCalled();
      expect(FakeRequest.made).toHaveLength(0);
    });

    it('fails when the file cannot be read', async () => {
      const file = makeFile(makeFileBuffer(200), () => {
        throw new Error('The file was moved.');
      });
      const uploader = makeUploader(file);

      await expect(uploader.load()).rejects.toMatchObject({
        status: UploadStatus.Failed,
        message: 'The file was moved.',
      });
      expect(uploader.getStatus()).toBe(UploadStatus.Failed);
      expect(FakeRequest.made).toHaveLength(0);
    });
  });

  describe('the end of a request', () => {
    it('reports progress, succeeds on the reply and removes its listeners', async () => {
      const uploader = makeUploader();
      const percents: number[] = [];
      uploader.subscribe(EVENTS.PROGRESS, (event: DicomFileUploaderProgressEvent) =>
        percents.push(event.percentComplete)
      );

      const { loaded, request } = await startUpload(uploader);
      request.sendBody(50, 100);
      expect(percents).toEqual([50]);
      expect(uploader.getStatus()).toBe(UploadStatus.InProgress);

      request.reply(200);
      await expect(loaded).resolves.toBeUndefined();
      expect(uploader.getStatus()).toBe(UploadStatus.Success);
      expect(listenerCount(request)).toBe(0);

      uploader.cancel();
      expect(request.abort).not.toHaveBeenCalled();
      expect(uploader.getStatus()).toBe(UploadStatus.Success);
    });

    it('reports a cancel while the body is sent as cancelled', async () => {
      const { uploader, loaded, request } = await startUpload();
      request.sendBody(10, 100);

      uploader.cancel();

      await expect(loaded).rejects.toMatchObject({
        status: UploadStatus.Cancelled,
        message: 'Cancelled',
      });
      expect(request.abort).toHaveBeenCalledTimes(1);
      expect(uploader.getStatus()).toBe(UploadStatus.Cancelled);
      expect(listenerCount(request)).toBe(0);
    });

    it('reports a cancel after the body is sent as cancelled, not failed', async () => {
      const { uploader, loaded, request } = await startUpload();
      request.sendBody(100, 100);
      request.finishBody();

      // The server has not replied yet. Only the request fires abort now.
      uploader.cancel();

      await expect(loaded).rejects.toMatchObject({ status: UploadStatus.Cancelled });
      expect(uploader.getStatus()).toBe(UploadStatus.Cancelled);
      expect(listenerCount(request)).toBe(0);
    });

    it('reports a timeout after the body is sent as a timeout', async () => {
      const { uploader, loaded, request } = await startUpload();
      request.sendBody(100, 100);
      request.finishBody();

      // Only the request fires timeout now.
      request.end('timeout');

      await expect(loaded).rejects.toMatchObject({
        status: UploadStatus.Failed,
        message: 'The request timed out.',
      });
      expect(uploader.getStatus()).toBe(UploadStatus.Failed);
      expect(listenerCount(request)).toBe(0);
    });

    it('fails on an error reply and removes its listeners', async () => {
      const { uploader, loaded, request } = await startUpload();

      request.reply(500);

      await expect(loaded).rejects.toMatchObject({
        status: UploadStatus.Failed,
        message: 'request failed',
      });
      expect(listenerCount(request)).toBe(0);
      uploader.cancel();
      expect(request.abort).not.toHaveBeenCalled();
      expect(uploader.getStatus()).toBe(UploadStatus.Failed);
    });

    it.each(['error', 'timeout'] as const)(
      'fails on a request %s and removes its listeners',
      async event => {
        const { uploader, loaded, request } = await startUpload();
        request.sendBody(10, 100);

        request.end(event);

        await expect(loaded).rejects.toMatchObject({ status: UploadStatus.Failed });
        expect(uploader.getStatus()).toBe(UploadStatus.Failed);
        expect(listenerCount(request)).toBe(0);
      }
    );

    it('removes its listeners when the store fails before it sends the request', async () => {
      mockStoreDicom.mockImplementation(() =>
        Promise.reject(new Error('The data source has no store endpoint.'))
      );
      const { uploader, loaded, request } = await startUpload();

      await expect(loaded).rejects.toMatchObject({
        status: UploadStatus.Failed,
        message: 'The data source has no store endpoint.',
      });
      expect(listenerCount(request)).toBe(0);

      // The request was never sent: a later cancel has nothing to abort.
      uploader.cancel();
      expect(request.abort).not.toHaveBeenCalled();
      expect(uploader.getStatus()).toBe(UploadStatus.Failed);
    });

    it('removes its listeners when the store throws instead of returning a promise', async () => {
      mockStoreDicom.mockImplementation(() => {
        throw new Error('The store is not ready.');
      });
      const { loaded, request } = await startUpload();

      await expect(loaded).rejects.toMatchObject({
        status: UploadStatus.Failed,
        message: 'The store is not ready.',
      });
      expect(listenerCount(request)).toBe(0);
    });

    it('settles as failed when the store rejects with no reason', async () => {
      mockStoreDicom.mockImplementation(() => Promise.reject(undefined));
      const uploader = makeUploader();
      const settled = jest.fn();

      uploader.load().then(settled, settled);
      await flush();

      expect(settled).toHaveBeenCalledWith(
        expect.objectContaining({ status: UploadStatus.Failed, message: 'The request failed.' })
      );
      expect(listenerCount(FakeRequest.made[0])).toBe(0);
    });
  });

  describe('a cancel', () => {
    it('settles the load at once while the file is read, and the file is never sent', async () => {
      const { file, finishRead } = makeFileWithPendingRead();
      const uploader = makeUploader(file);
      const settled = jest.fn();
      uploader.load().then(settled, settled);
      await flush();
      expect(file.arrayBuffer).toHaveBeenCalledTimes(1);

      uploader.cancel();
      expect(uploader.getStatus()).toBe(UploadStatus.Cancelled);
      await flush();
      expect(settled).toHaveBeenCalledWith(
        expect.objectContaining({ status: UploadStatus.Cancelled, message: 'Cancelled' })
      );

      // The read ends after the cancel.
      finishRead(makeFileBuffer(200));
      await flush();

      expect(mockStoreDicom).not.toHaveBeenCalled();
      expect(FakeRequest.made).toHaveLength(0);
      expect(uploader.getStatus()).toBe(UploadStatus.Cancelled);
    });

    it('stays a cancel when the read fails after it', async () => {
      const { file, failRead } = makeFileWithPendingRead();
      const uploader = makeUploader(file);
      const loaded = uploader.load();

      uploader.cancel();
      failRead(new Error('The file was moved.'));

      await expect(loaded).rejects.toMatchObject({ status: UploadStatus.Cancelled });
      await flush();
      expect(uploader.getStatus()).toBe(UploadStatus.Cancelled);
    });

    it('before the load starts makes the load reject without reading the file', async () => {
      const file = makeFile(makeFileBuffer(200));
      const uploader = makeUploader(file);

      uploader.cancel();
      expect(uploader.getStatus()).toBe(UploadStatus.Cancelled);

      await expect(uploader.load()).rejects.toMatchObject({ status: UploadStatus.Cancelled });
      expect(file.arrayBuffer).not.toHaveBeenCalled();
      expect(mockStoreDicom).not.toHaveBeenCalled();
    });

    it('aborts a request that the store sends only after it', async () => {
      // A store that sends later, for example once it has fetched a token.
      let sendNow: () => Promise<void>;
      mockStoreDicom.mockImplementation(
        (dicomFile, request) =>
          new Promise<void>((resolve, reject) => {
            sendNow = () => sendAsDicomWebClient(request).then(resolve, reject);
          })
      );
      const { uploader, loaded, request } = await startUpload();

      uploader.cancel();
      await expect(loaded).rejects.toMatchObject({ status: UploadStatus.Cancelled });

      await sendNow!().catch(() => undefined);
      await flush();

      expect(request.wentOut).toBe(false);
      expect(uploader.getStatus()).toBe(UploadStatus.Cancelled);
      expect(listenerCount(request)).toBe(0);
    });

    it('stays a cancel when the store succeeds after it', async () => {
      // A store that sends a request of its own, which a cancel cannot abort.
      let succeed: () => void;
      mockStoreDicom.mockImplementation(
        () =>
          new Promise<void>(resolve => {
            succeed = resolve;
          })
      );
      const { uploader, loaded } = await startUpload();

      uploader.cancel();
      succeed!();
      await flush();

      await expect(loaded).rejects.toMatchObject({ status: UploadStatus.Cancelled });
      expect(uploader.getStatus()).toBe(UploadStatus.Cancelled);
    });

    it('lets a request that the store sends without a cancel go out', async () => {
      let sendNow: () => Promise<void>;
      mockStoreDicom.mockImplementation(
        (dicomFile, request) =>
          new Promise<void>((resolve, reject) => {
            sendNow = () => sendAsDicomWebClient(request).then(resolve, reject);
          })
      );
      const { loaded, request } = await startUpload();

      const sent = sendNow!();
      expect(request.wentOut).toBe(true);
      request.reply(200);
      await sent;

      await expect(loaded).resolves.toBeUndefined();
      expect(listenerCount(request)).toBe(0);
    });
  });
});
