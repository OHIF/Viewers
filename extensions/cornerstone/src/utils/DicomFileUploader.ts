import { PubSubService } from '@ohif/core';

/** The store owns the request while the upload is in progress. */
export interface UploadDataSource {
  store: {
    dicom(file: ArrayBuffer, request: XMLHttpRequest): Promise<unknown>;
  };
}

export const EVENTS = {
  PROGRESS: 'event:DicomFileUploader:progress',
};

export interface DicomFileUploaderEvent {
  /** The id of the upload, as `getFileId()` returns it. */
  fileId: string;
}

export interface DicomFileUploaderProgressEvent extends DicomFileUploaderEvent {
  percentComplete: number;
}

export enum UploadStatus {
  NotStarted,
  InProgress,
  Success,
  Failed,
  Cancelled,
}

type CancelOrFailed = UploadStatus.Cancelled | UploadStatus.Failed;

// The events that end a request without a reply from the server. The request
// fires them in every case. Its upload object fires them only while the body
// is still being sent, so a cancel after the last byte is sent would be missed
// there.
const REQUEST_END_EVENTS = ['abort', 'error', 'timeout'] as const;

type RequestEndCallbacks = Record<(typeof REQUEST_END_EVENTS)[number], () => void>;

export class UploadRejection {
  message: string;
  status: CancelOrFailed;

  constructor(status: CancelOrFailed, message: string) {
    this.message = message;
    this.status = status;
  }
}

// The number of the last upload made. It makes each upload's id.
let lastUploadNumber = 0;

export default class DicomFileUploader extends PubSubService {
  private _file: File;
  private _fileId: string;
  private _dataSource: UploadDataSource;
  private _loadPromise: Promise<void> | undefined;
  // Rejects the load promise. It does nothing until the load starts.
  private _rejectLoad: (rejection: UploadRejection) => void = () => undefined;
  private _abortController = new AbortController();
  private _status: UploadStatus = UploadStatus.NotStarted;
  private _percentComplete = 0;

  constructor(file: File, dataSource: UploadDataSource) {
    super(EVENTS);
    this._file = file;
    // The id tells uploads apart, for example as a React key. It is not an
    // image id: the upload reads the file itself, so it adds nothing to the
    // image loader's file list, where it would stay for the session.
    this._fileId = `upload:${++lastUploadNumber}`;
    this._dataSource = dataSource;
  }

  getFileId(): string {
    return this._fileId;
  }

  getFileName(): string {
    return this._file.name;
  }

  getFileSize(): number {
    return this._file.size;
  }

  /**
   * Stops the upload and settles it as cancelled at once, also while the file
   * is still being read. A file read after the cancel is not sent, and the
   * request is aborted, even if the store sends it later. Does nothing once
   * the upload has ended.
   */
  cancel(): void {
    if (this._hasEnded()) {
      return;
    }
    this._abortController.abort();
    this._reject(new UploadRejection(UploadStatus.Cancelled, 'Cancelled'));
  }

  getStatus(): UploadStatus {
    return this._status;
  }

  getPercentComplete(): number {
    return this._percentComplete;
  }

  async load(): Promise<void> {
    if (this._loadPromise) {
      // Already started loading, return the load promise.
      return this._loadPromise;
    }

    this._loadPromise = new Promise<void>((resolve, reject) => {
      if (this._status === UploadStatus.Cancelled) {
        // Cancelled before it started: there is nothing to read or send.
        reject(new UploadRejection(UploadStatus.Cancelled, 'Cancelled'));
        return;
      }
      this._rejectLoad = reject;

      // Fires progress events while the body is sent.
      const progressCallback = (evt: ProgressEvent) => {
        if (!evt.lengthComputable) {
          // Progress computation is not possible.
          return;
        }

        this._status = UploadStatus.InProgress;

        this._percentComplete = Math.round((100 * evt.loaded) / evt.total);
        this._broadcastEvent(EVENTS.PROGRESS, {
          fileId: this._fileId,
          percentComplete: this._percentComplete,
        });
      };

      // Settle the promise when the request ends without a reply.
      const endCallbacks: RequestEndCallbacks = {
        timeout: () => {
          this._reject(new UploadRejection(UploadStatus.Failed, 'The request timed out.'));
        },
        abort: () => {
          this._reject(new UploadRejection(UploadStatus.Cancelled, 'Cancelled'));
        },
        error: () => {
          this._reject(new UploadRejection(UploadStatus.Failed, 'The request failed.'));
        },
      };

      // First read the file. A read that throws rejects like a failed one.
      Promise.resolve()
        .then(() => this._file.arrayBuffer())
        .then(async dicomFile => {
          if (this._abortController.signal.aborted) {
            // Cancelled while the file was read. The cancel settled the load:
            // only make sure the file is not sent.
            return;
          }

          if (!this._checkDicomFile(dicomFile)) {
            // The file is not DICOM
            this._reject(new UploadRejection(UploadStatus.Failed, 'Not a valid DICOM file.'));
            return;
          }

          const request = new XMLHttpRequest();
          const removeRequestCallbacks = this._addRequestCallbacks(
            request,
            progressCallback,
            endCallbacks
          );

          try {
            // Do the actual upload by supplying the DICOM file and upload callbacks/listeners.
            await this._dataSource.store.dicom(dicomFile, request);
            // A cancel during the store call has settled the load already.
            if (!this._hasEnded()) {
              this._status = UploadStatus.Success;
              resolve();
            }
          } catch (reason) {
            this._reject(reason);
          } finally {
            removeRequestCallbacks();
          }
        })
        .catch(reason => {
          this._reject(reason);
        });
    });

    return this._loadPromise;
  }

  /** Whether the upload succeeded, failed or was cancelled: the status is final then. */
  private _hasEnded(): boolean {
    return (
      this._status === UploadStatus.Success ||
      this._status === UploadStatus.Failed ||
      this._status === UploadStatus.Cancelled
    );
  }

  private _reject(reason: any) {
    if (this._hasEnded()) {
      return;
    }

    if (reason instanceof UploadRejection) {
      this._status = reason.status;
      this._rejectLoad(reason);
      return;
    }

    this._status = UploadStatus.Failed;

    // A store may reject with nothing. Reading a message off that would throw
    // here, after the status is set, and the load promise would never settle.
    if (reason?.message) {
      this._rejectLoad(new UploadRejection(UploadStatus.Failed, reason.message));
      return;
    }

    this._rejectLoad(new UploadRejection(UploadStatus.Failed, reason ?? 'The request failed.'));
  }

  /**
   * Adds the listeners of one upload to its request and to the cancel signal.
   * Returns the function that removes them. It runs at the request's loadend,
   * and again when the store call settles, because a store that fails before
   * it sends the request never fires loadend. Removing twice does nothing.
   */
  private _addRequestCallbacks(
    request: XMLHttpRequest,
    progressCallback: (evt: ProgressEvent) => void,
    endCallbacks: RequestEndCallbacks
  ): () => void {
    const abortCallback = () => request.abort();
    this._abortController.signal.addEventListener('abort', abortCallback);

    // abort() does nothing to a request that is not sent yet, so a store that
    // sends it after a cancel, for example once it has a token, would still
    // upload the file. send() fires loadstart before the request goes out, and
    // an abort there makes send() return without sending.
    const sendCallback = () => {
      if (this._abortController.signal.aborted) {
        request.abort();
      }
    };
    request.addEventListener('loadstart', sendCallback);

    request.upload.addEventListener('progress', progressCallback);
    for (const eventName of REQUEST_END_EVENTS) {
      request.addEventListener(eventName, endCallbacks[eventName]);
    }

    const cleanUpCallback = () => {
      this._abortController.signal.removeEventListener('abort', abortCallback);
      request.removeEventListener('loadstart', sendCallback);

      request.upload.removeEventListener('progress', progressCallback);
      for (const eventName of REQUEST_END_EVENTS) {
        request.removeEventListener(eventName, endCallbacks[eventName]);
      }

      request.removeEventListener('loadend', cleanUpCallback);
    };
    request.addEventListener('loadend', cleanUpCallback);

    return cleanUpCallback;
  }

  private _checkDicomFile(arrayBuffer: ArrayBuffer): boolean {
    // A Part 10 file has a 128 byte preamble and "DICM" before its first element.
    if (arrayBuffer.byteLength <= 132) {
      return false;
    }
    const arr = new Uint8Array(arrayBuffer.slice(128, 132));
    // bytes from 128 to 132 must be "DICM"
    return Array.from('DICM').every((char, i) => char.charCodeAt(0) === arr[i]);
  }
}
