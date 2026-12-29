import { DicomMetadataStore } from '@ohif/core';

// Capture this signal before starting I/O. A completed request from a closed
// mode must never publish metadata into the next mode, even for the same study.
let session = new AbortController();

export function dataSourceSignal(): AbortSignal {
  return session.signal;
}

export function endDataSourceSession(): void {
  session.abort();
  session = new AbortController();
  DicomMetadataStore.endSession();
}

export function checkDataSourceSession(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new DOMException('The viewer session ended.', 'AbortError');
  }
}
