/** The bytes of a bulkdata value: an ArrayBuffer, or a view of one. */
export type BulkDataBytes = ArrayBuffer | ArrayBufferView;

/** A naturalized bulkdata value. `Value` caches the retrieved bytes. */
export type BulkDataValue = {
  BulkDataURI: string;
  Value?: BulkDataBytes;
};

/**
 * Options of a bulkdata retrieve. `mediaType` asks for that type first, with
 * `application/octet-stream` as the fallback; `mediaTypes` replaces that list.
 * Every option also goes to the client's `retrieveBulkData` as given.
 */
export type RetrieveBulkDataOptions = {
  mediaType?: string;
  mediaTypes?: { mediaType: string; transferSyntaxUID?: string }[];
  [option: string]: unknown;
};

/** The bulkdata retrieve of a DICOMweb client, such as `StaticWadoClient`. */
export type BulkDataClient = {
  retrieveBulkData(options: RetrieveBulkDataOptions & { BulkDataURI: string }): Promise<unknown>;
};

/**
 * A bindable function that retrieves bulkdata against `this` DICOMweb client
 * and caches the resolved buffer on the given value element.
 *
 * @param value - A bound value that stores the retrieved buffer.
 * @param options - Options such as the requested content type.
 * @returns The first part with bytes, or undefined when no part has any.
 */
export default function retrieveBulkData(
  this: BulkDataClient,
  value: BulkDataValue,
  options: RetrieveBulkDataOptions = {}
): Promise<BulkDataBytes | undefined> {
  const { mediaType } = options;
  const useOptions = {
    // The bulkdata fetches work with either multipart or singlepart, so set
    // multipart to false to let the server decide which type to respond with.
    multipart: false,
    BulkDataURI: value.BulkDataURI,
    mediaTypes: mediaType ? [{ mediaType }, { mediaType: 'application/octet-stream' }] : undefined,
    ...options,
  };

  return this.retrieveBulkData(useOptions).then(response => {
    const ret = firstPartWithBytes(response);
    value.Value = ret;
    return ret;
  });
}

/**
 * Single-part clients return a bare ArrayBuffer. Multipart clients return an
 * array; DICOM PDF/video payloads may occupy different positions, so select
 * the first non-empty part in that response shape.
 */
function firstPartWithBytes(response: unknown): BulkDataBytes | undefined {
  const parts: unknown[] = Array.isArray(response) ? response : [response];
  return parts.find((part): part is BulkDataBytes => isBytes(part) && part.byteLength > 0);
}

function isBytes(value: unknown): value is BulkDataBytes {
  // A tag check, because `instanceof ArrayBuffer` fails for a buffer of another realm.
  return (
    ArrayBuffer.isView(value) || Object.prototype.toString.call(value) === '[object ArrayBuffer]'
  );
}
