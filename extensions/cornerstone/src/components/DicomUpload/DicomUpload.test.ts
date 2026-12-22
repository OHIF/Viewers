/**
 * The DICOM upload dialog.
 *
 * - Its "Add folder" input asks the browser for a folder.
 * - Its progress bar is the `ui.progressLoadingBar` customization. The bar
 *   gets `progress` as a percent from 0 to 100, or undefined for an
 *   indeterminate bar, and never NaN.
 * - Uploads that the user cancels do not count as errors.
 * - The dialog owns its uploads. When it closes, for example when a mode
 *   change hides the modal, it cancels the ones still running, a file read
 *   after that is never sent, and no progress listener stays behind. A new
 *   dialog uploads a file again.
 * - The extra effect runs of strict mode, and a new list of the same uploads,
 *   neither cancel an upload nor count one twice.
 *
 * The uploaders, the modal provider and the modal service are real. The files,
 * their reads and the store are local stand-ins, and the test fires the
 * request events a browser would. No file data or server is used.
 */
import { createElement, ReactNode, StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import UIModalService, {
  ModalOptions,
} from '../../../../../platform/core/src/services/UIModalService';
import { ModalProvider } from '../../../../../platform/ui-next/src/contextProviders/ModalProvider';
import DicomFileUploader, { EVENTS, UploadStatus } from '../../utils/DicomFileUploader';
import DicomUpload from './DicomUpload';
import DicomUploadProgress from './DicomUploadProgress';

const mockBarProgress: Array<number | undefined> = [];

jest.mock('@ohif/core', () => ({
  PubSubService: jest.requireActual(
    '../../../../../platform/core/src/services/_shared/pubSubServiceInterface'
  ).PubSubService,
  useSystem: () => ({
    servicesManager: {
      services: {
        customizationService: {
          getCustomization: (id: string) =>
            id === 'ui.progressLoadingBar' ? MockProgressLoadingBar : undefined,
        },
      },
    },
  }),
}));
jest.mock('@ohif/ui-next', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  return {
    Button: ({ children, onClick }) => React.createElement('button', { onClick }, children),
    Icons: {
      ByName: () => null,
      Close: ({ onClick }) => React.createElement('button', { onClick }, 'Cancel upload'),
    },
  };
});
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

/** The customized bar: records each `progress` it is given. */
function MockProgressLoadingBar({ progress }: { progress?: number }) {
  mockBarProgress.push(progress);
  return createElement('div', { 'data-testid': 'upload-bar' });
}

/** The modal the provider draws around its content. */
function TestModal({ children }: { children: ReactNode }) {
  return createElement('div', { role: 'dialog' }, children);
}

/** A file buffer with "DICM" at byte 128. */
function makeFileBuffer(byteLength: number): ArrayBuffer {
  const bytes = new Uint8Array(byteLength);
  if (byteLength >= 132) {
    bytes.set(
      Array.from('DICM', char => char.charCodeAt(0)),
      128
    );
  }
  return bytes.buffer;
}

/** One store call: the request the uploader gave and the ends of its promise. */
type StoreCall = {
  request: XMLHttpRequest & { abort: jest.Mock };
  resolve: () => void;
  reject: (reason: unknown) => void;
};

let storeCalls: StoreCall[];
// The file reads the test has not finished, by file name.
let fileReads: Map<string, (fileBuffer: ArrayBuffer) => void>;

/** A file whose read the test finishes with `readFile`. */
function makeFile(name: string, size: number): File {
  return {
    name,
    size,
    arrayBuffer: () =>
      new Promise<ArrayBuffer>(resolve => {
        fileReads.set(name, resolve);
      }),
  } as unknown as File;
}

const dataSource = {
  store: {
    dicom: (dicomFile: ArrayBuffer, request: XMLHttpRequest) =>
      new Promise<void>((resolve, reject) => {
        // The request is never sent. abort() does what a browser does with a
        // request whose body is still being sent: the client rejects, the
        // upload object fires abort and loadend, then the request does.
        const abort = jest.fn(() => {
          reject(new Error('request failed'));
          for (const target of [request.upload, request]) {
            target.dispatchEvent(new ProgressEvent('abort'));
            target.dispatchEvent(new ProgressEvent('loadend'));
          }
        });
        request.abort = abort;
        storeCalls.push({ request: request as StoreCall['request'], resolve, reject });
      }),
  },
};

const flush = () =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });

beforeEach(() => {
  storeCalls = [];
  fileReads = new Map();
  mockBarProgress.length = 0;
});

afterEach(() => {
  jest.restoreAllMocks();
});

function makeUploaders(sizes: number[]) {
  return sizes.map(
    (size, index) => new DicomFileUploader(makeFile(`file${index}.dcm`, size), dataSource)
  );
}

function renderProgress(uploaders: DicomFileUploader[], onComplete = jest.fn()) {
  render(createElement(DicomUploadProgress, { dicomFileUploaderArr: uploaders, onComplete }));
  return onComplete;
}

/** Finishes the read of the named file. */
async function readFile(name: string, fileBuffer: ArrayBuffer) {
  // An upload starts its read a microtask after its load starts.
  await flush();
  const finishRead = fileReads.get(name);
  expect(finishRead).toBeDefined();
  fileReads.delete(name);
  finishRead(fileBuffer);
  await flush();
}

function sendBody(call: StoreCall, loaded: number, total: number) {
  act(() => {
    call.request.upload.dispatchEvent(
      new ProgressEvent('progress', { lengthComputable: true, loaded, total })
    );
  });
}

function expectOnlyBarContractValues() {
  expect(mockBarProgress.length).toBeGreaterThan(0);
  for (const progress of mockBarProgress) {
    if (progress !== undefined) {
      expect(Number.isFinite(progress)).toBe(true);
      expect(progress).toBeGreaterThanOrEqual(0);
      expect(progress).toBeLessThanOrEqual(100);
    }
  }
}

/**
 * Opens the dialog in strict mode through the modal service, as the work list
 * does: once the upload starts, it shows the same content again.
 */
function openUploadDialog(onComplete = jest.fn()) {
  const uiModalService = new UIModalService();
  render(
    createElement(
      StrictMode,
      null,
      createElement(ModalProvider, { modal: TestModal, service: uiModalService, children: null })
    )
  );
  const options: ModalOptions = {
    content: DicomUpload,
    contentProps: {
      dataSource,
      onComplete: () => {
        onComplete();
        uiModalService.hide();
      },
      onStarted: () => uiModalService.show(options),
    },
  };
  act(() => uiModalService.show(options));
  return { uiModalService, options };
}

/** Picks files with "Add files", as the browser's file dialog does. */
async function pickFiles(files: File[]) {
  const filesInput = document.querySelector('input[type="file"]:not([webkitdirectory])');
  fireEvent.change(filesInput, { target: { files } });
  await flush();
}

/** The uploads that started, by file name. */
function startedUploads(loads: jest.SpyInstance): Map<string, DicomFileUploader> {
  const uploaders = new Set<DicomFileUploader>(loads.mock.contexts);
  return new Map([...uploaders].map(uploader => [uploader.getFileName(), uploader]));
}

describe('DicomUpload', () => {
  it('asks the browser for a folder from "Add folder" only', () => {
    const { container } = render(
      createElement(DicomUpload, { dataSource, onComplete: jest.fn(), onStarted: jest.fn() })
    );

    const [filesInput, folderInput] = Array.from(container.querySelectorAll('input'));
    expect(filesInput.hasAttribute('webkitdirectory')).toBe(false);
    expect(folderInput.getAttribute('webkitdirectory')).toBe('true');
    expect(container.querySelector('[mozdirectory]')).toBeNull();
  });

  it('cancels the uploads still running when a mode change hides it, and sends no file read after', async () => {
    const loads = jest.spyOn(DicomFileUploader.prototype, 'load');
    const { uiModalService } = openUploadDialog();
    await pickFiles([
      makeFile('sent.dcm', 200),
      makeFile('sending.dcm', 200),
      makeFile('reading.dcm', 200),
    ]);
    const uploads = startedUploads(loads);
    expect([...uploads.keys()].sort()).toEqual(['reading.dcm', 'sending.dcm', 'sent.dcm']);

    await readFile('sent.dcm', makeFileBuffer(200));
    await readFile('sending.dcm', makeFileBuffer(200));
    expect(storeCalls).toHaveLength(2);
    await act(async () => storeCalls[0].resolve());
    sendBody(storeCalls[1], 50, 200);
    expect(screen.getByText('1 of 3')).toBeTruthy();

    act(() => uiModalService.onModeExit());

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(uploads.get('sent.dcm').getStatus()).toBe(UploadStatus.Success);
    expect(uploads.get('sending.dcm').getStatus()).toBe(UploadStatus.Cancelled);
    expect(storeCalls[1].request.abort).toHaveBeenCalledTimes(1);
    expect(uploads.get('reading.dcm').getStatus()).toBe(UploadStatus.Cancelled);
    for (const upload of uploads.values()) {
      expect(upload.listeners[EVENTS.PROGRESS] ?? []).toHaveLength(0);
    }

    // The read that nobody can see any more ends: its file is not sent.
    await readFile('reading.dcm', makeFileBuffer(200));
    expect(storeCalls).toHaveLength(2);
    expect(uploads.get('reading.dcm').getStatus()).toBe(UploadStatus.Cancelled);
  });

  it('uploads a file again in a new dialog after the user cancelled it and closed the first', async () => {
    const onComplete = jest.fn();
    const { uiModalService, options } = openUploadDialog(onComplete);
    await pickFiles([makeFile('image.dcm', 200)]);

    fireEvent.click(screen.getByText('Cancel All Uploads'));
    await flush();
    expect(screen.getByText('Completed!')).toBeTruthy();
    fireEvent.click(screen.getByText('Close'));
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();

    // The read of the cancelled file ends after the dialog closed.
    await readFile('image.dcm', makeFileBuffer(200));
    expect(storeCalls).toHaveLength(0);

    act(() => uiModalService.show(options));
    await pickFiles([makeFile('image.dcm', 200)]);
    await readFile('image.dcm', makeFileBuffer(200));
    expect(storeCalls).toHaveLength(1);
    await act(async () => storeCalls[0].resolve());

    expect(screen.getByText('Completed!')).toBeTruthy();
    expect(screen.queryByText(/error/)).toBeNull();
    fireEvent.click(screen.getByText('Close'));
    expect(onComplete).toHaveBeenCalledTimes(2);
  });
});

describe('DicomUploadProgress', () => {
  it('draws the customized bar, indeterminate first, then the percent of all bytes', async () => {
    const onComplete = renderProgress(makeUploaders([100, 300]));
    expect(screen.getByTestId('upload-bar')).toBeTruthy();
    expect(mockBarProgress[0]).toBeUndefined();

    await readFile('file0.dcm', makeFileBuffer(200));
    await readFile('file1.dcm', makeFileBuffer(200));
    expect(storeCalls).toHaveLength(2);

    // Half of the 100 byte file: 50 of 400 bytes.
    sendBody(storeCalls[0], 50, 100);
    expect(mockBarProgress.at(-1)).toBe(12.5);
    expect(screen.getByText('13%')).toBeTruthy();

    await act(async () => {
      storeCalls[0].resolve();
      storeCalls[1].resolve();
    });
    expect(screen.getByText('Completed!')).toBeTruthy();
    expectOnlyBarContractValues();

    fireEvent.click(screen.getByText('Close'));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('gives the bar no NaN when every file is empty', async () => {
    renderProgress(makeUploaders([0, 0]));

    // The first empty file fails the DICOM check while the second is read.
    await readFile('file0.dcm', makeFileBuffer(0));
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(screen.getByTestId('upload-bar')).toBeTruthy();
    expect(screen.getByText('0%')).toBeTruthy();
    expectOnlyBarContractValues();

    await readFile('file1.dcm', makeFileBuffer(0));
    expect(screen.getByText('Completed with 2 errors!')).toBeTruthy();
    expectOnlyBarContractValues();
  });

  it('does not count uploads the user cancels as errors', async () => {
    const uploaders = makeUploaders([200, 200]);
    const cancels = uploaders.map(uploader => jest.spyOn(uploader, 'cancel'));
    renderProgress(uploaders);
    await readFile('file0.dcm', makeFileBuffer(200));
    await readFile('file1.dcm', makeFileBuffer(200));
    sendBody(storeCalls[0], 100, 200);

    fireEvent.click(screen.getByText('Cancel All Uploads'));
    await flush();

    for (const cancel of cancels) {
      expect(cancel).toHaveBeenCalledTimes(1);
    }
    expect(screen.getByText('Completed!')).toBeTruthy();
    expect(screen.queryByText(/error/)).toBeNull();
    expectOnlyBarContractValues();
  });

  it('starts and counts each upload once in strict mode, and cancels none', async () => {
    const uploaders = makeUploaders([200, 200]);
    const loads = uploaders.map(uploader => jest.spyOn(uploader, 'load'));
    const cancels = uploaders.map(uploader => jest.spyOn(uploader, 'cancel'));
    render(
      createElement(
        StrictMode,
        null,
        createElement(DicomUploadProgress, {
          dicomFileUploaderArr: uploaders,
          onComplete: jest.fn(),
        })
      )
    );
    await readFile('file0.dcm', makeFileBuffer(200));
    await readFile('file1.dcm', makeFileBuffer(200));
    expect(storeCalls).toHaveLength(2);

    // All of one 200 byte file: 200 of 400 bytes.
    await act(async () => storeCalls[0].resolve());
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(mockBarProgress.at(-1)).toBe(50);

    await act(async () => storeCalls[1].reject(new Error('The server refused the file.')));
    expect(screen.getByText('Completed with 1 error!')).toBeTruthy();
    for (const load of loads) {
      expect(load).toHaveBeenCalled();
    }
    for (const cancel of cancels) {
      expect(cancel).not.toHaveBeenCalled();
    }
  });

  it('counts each upload once when it is given a new list of the same uploads', async () => {
    const uploaders = makeUploaders([100, 300]);
    const { rerender } = render(
      createElement(DicomUploadProgress, { dicomFileUploaderArr: uploaders, onComplete: jest.fn() })
    );
    await readFile('file0.dcm', makeFileBuffer(200));
    await readFile('file1.dcm', makeFileBuffer(200));

    // Half of the 300 byte file, then all of the 100 byte one: 250 of 400 bytes.
    sendBody(storeCalls[1], 150, 300);
    await act(async () => storeCalls[0].resolve());
    expect(mockBarProgress.at(-1)).toBe(62.5);
    expect(screen.getByText('1 of 2')).toBeTruthy();

    rerender(
      createElement(DicomUploadProgress, {
        dicomFileUploaderArr: [...uploaders],
        onComplete: jest.fn(),
      })
    );
    await flush();
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(mockBarProgress.at(-1)).toBe(62.5);

    // Three quarters of the 300 byte file: 325 of 400 bytes.
    sendBody(storeCalls[1], 225, 300);
    expect(mockBarProgress.at(-1)).toBe(81.25);

    await act(async () => storeCalls[1].resolve());
    expect(screen.getByText('Completed!')).toBeTruthy();
    expect(screen.queryByText(/error/)).toBeNull();
    expectOnlyBarContractValues();
  });
});
