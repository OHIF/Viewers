import { derivedDisplaySets } from '@ohif/core';
import type { Types } from '@ohif/core';

type HeadersInterface = Types.HeadersInterface;

/**
 * The instance whose Part 10 file is retrieved. Only its three UIDs are read:
 * the server is always the one the data source is configured with, never a
 * root or URL that the instance carries.
 */
export type Part10Instance = {
  StudyInstanceUID?: string;
  SeriesInstanceUID?: string;
  SOPInstanceUID?: string;
  /** The older spelling, read when `SOPInstanceUID` is not set. */
  SopInstanceUID?: string;
};

/** What `retrieve.part10` takes. */
export type Part10Request = {
  instance: Part10Instance;
  /** Aborting it rejects the retrieve with the signal's reason. */
  signal?: AbortSignal;
};

/** The options of a DICOMweb client's `retrieveInstance`. */
type RetrieveInstanceOptions = {
  studyInstanceUID: string;
  seriesInstanceUID: string;
  sopInstanceUID: string;
};

/** The configured DICOMweb client, such as `StaticWadoClient`. */
export type Part10Client = {
  headers: HeadersInterface;
  retrieveInstance(options: RetrieveInstanceOptions): unknown;
};

/**
 * A UID is put into the request path, so it may hold only dot-separated
 * letters, digits, '-' and '_': no '/', '?', '#', '%', space or '..' segment.
 */
const UID_PATTERN = /^[0-9A-Za-z_-]+(?:\.[0-9A-Za-z_-]+)*$/;

/**
 * Retrieves one instance as a DICOM Part 10 file through the configured
 * client, with the authorization of the moment the request starts.
 *
 * - An aborted signal rejects with its reason before any request starts.
 * - The client takes no signal, so an abort during the request rejects at
 *   once and drops the response when it comes.
 * - A signal aborted before the caller gets the bytes rejects as well.
 * - A missing, empty or unsafe UID, and a response without bytes, reject
 *   with an error that names the problem.
 */
export async function retrievePart10(
  {
    client,
    getAuthorizationHeader,
  }: { client?: Part10Client; getAuthorizationHeader?: () => HeadersInterface },
  request: Part10Request
): Promise<ArrayBuffer> {
  const signal = request?.signal;
  derivedDisplaySets.throwIfAborted(signal);
  const options = readPart10UIDs(request?.instance);
  if (!client || !getAuthorizationHeader) {
    throw new Error('retrieve.part10: the DICOMweb data source is not initialized');
  }
  // The client is shared and each request reads its headers as it starts, so
  // set them right before this one: the current token, and no Accept header
  // that another request left.
  client.headers = getAuthorizationHeader();
  const response = await derivedDisplaySets.raceAbort(
    Promise.resolve(client.retrieveInstance(options)),
    signal
  );
  derivedDisplaySets.throwIfAborted(signal);
  return toPart10Buffer(response);
}

/** Whether `retrievePart10` accepts the UIDs of this instance. */
export function hasPart10UIDs(instance: unknown): boolean {
  try {
    readPart10UIDs(instance);
    return true;
  } catch {
    return false;
  }
}

function readPart10UIDs(instance: unknown): RetrieveInstanceOptions {
  if (!instance || typeof instance !== 'object') {
    throw new Error('retrieve.part10 needs the instance to retrieve');
  }
  const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID, SopInstanceUID } =
    instance as Part10Instance;
  return {
    studyInstanceUID: checkUID('StudyInstanceUID', StudyInstanceUID),
    seriesInstanceUID: checkUID('SeriesInstanceUID', SeriesInstanceUID),
    sopInstanceUID: checkUID('SOPInstanceUID', SOPInstanceUID || SopInstanceUID),
  };
}

function checkUID(name: string, value: unknown): string {
  if (value === undefined || value === null || value === '') {
    throw new Error(`retrieve.part10: the instance has no ${name}`);
  }
  if (typeof value !== 'string' || !UID_PATTERN.test(value)) {
    throw new Error(`retrieve.part10: the ${name} of the instance is not a valid UID`);
  }
  return value;
}

/**
 * The Part 10 bytes of a response: an ArrayBuffer, the first part of a
 * multipart response, or exactly the bytes that a typed view covers.
 */
function toPart10Buffer(response: unknown): ArrayBuffer {
  const part = Array.isArray(response) ? response[0] : response;
  let buffer: ArrayBuffer;
  if (isArrayBuffer(part)) {
    buffer = part;
  } else if (ArrayBuffer.isView(part)) {
    buffer = viewedBytes(part);
  } else if (part === undefined || part === null) {
    throw new Error('retrieve.part10: the server returned no Part 10 data');
  } else {
    const type = Object.prototype.toString.call(part).slice(8, -1);
    throw new Error(`retrieve.part10: the server response is not Part 10 bytes (${type})`);
  }
  if (!buffer.byteLength) {
    throw new Error('retrieve.part10: the server returned an empty Part 10 instance');
  }
  return buffer;
}

function viewedBytes({ buffer, byteOffset, byteLength }: ArrayBufferView): ArrayBuffer {
  if (isArrayBuffer(buffer) && byteOffset === 0 && byteLength === buffer.byteLength) {
    return buffer;
  }
  // A copy of exactly the viewed bytes: the buffer may be pooled, shared or
  // hold the other parts of a multipart response.
  return new Uint8Array(buffer, byteOffset, byteLength).slice().buffer;
}

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  // A tag check, because `instanceof ArrayBuffer` fails for a buffer of another realm.
  return Object.prototype.toString.call(value) === '[object ArrayBuffer]';
}
