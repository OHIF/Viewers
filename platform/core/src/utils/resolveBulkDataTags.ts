/**
 * Resolve selected private values before INSTANCES_ADDED, while the source
 * can still retrieve bulk data. A naturalized DICOM JSON attribute may carry
 * inline bytes or a reference to them, even for short numbers and dates.
 */
import { findPrivateTag } from '@cornerstonejs/utils';
import type { PrivateTagLocation } from '@cornerstonejs/utils';

export type ResolvedBulkDataTag = {
  tag: string;
  creator?: string;
  /** Numeric by default. Text keeps the precision and spelling of date-time fields. */
  format?: 'number' | 'text';
};

const PHILIPS_PET = 'Philips PET Private Group';
const resolvedBulkDataTags = new Map<string, Omit<ResolvedBulkDataTag, 'tag'>>([
  ['70531000', { creator: PHILIPS_PET }], // Philips SUV Scale Factor
  ['70531009', { creator: PHILIPS_PET }], // Philips Activity Concentration Scale Factor
  ['0009100D', { creator: 'GEMS_PETD_01', format: 'text' }], // GE post-injection date time
]);

/**
 * Registers additional tags to be resolved from bulkdata during metadata
 * ingestion: an 8-digit hex tag (`'00091001'`), or `{ tag, creator }` for a
 * private tag. With a creator, the tag is found by its group, its creator and
 * its element number (`getPrivateTagValue` rules), so the xx block digits of
 * the hex tag do not matter, and the value is found in a dcmjs 1.0 private
 * block also after a copy of the instance.
 */
export function registerResolvedBulkDataTags(
  tags: string | ResolvedBulkDataTag | Array<string | ResolvedBulkDataTag>
): void {
  const list = Array.isArray(tags) ? tags : [tags];
  for (const entry of list) {
    const { tag, ...options } = typeof entry === 'string' ? { tag: entry } : entry;
    if (typeof tag === 'string' && tag.length) {
      const key = tag.toUpperCase();
      resolvedBulkDataTags.set(key, { ...resolvedBulkDataTags.get(key), ...options });
    }
  }
}

/**
 * Returns the tags currently registered for eager bulkdata resolution.
 */
export function getResolvedBulkDataTags(): string[] {
  return [...resolvedBulkDataTags.keys()];
}

function toUint8(raw: unknown): Uint8Array | undefined {
  // Check views first: ArrayBuffer.isView is realm-agnostic.
  if (ArrayBuffer.isView(raw)) {
    const view = raw as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  // `instanceof ArrayBuffer` is realm-specific, so fall back to a tag check so
  // that buffers created in another realm (workers, tests) are still handled.
  if (
    raw instanceof ArrayBuffer ||
    Object.prototype.toString.call(raw) === '[object ArrayBuffer]'
  ) {
    return new Uint8Array(raw as ArrayBuffer);
  }
  return undefined;
}

// A DS/IS value is printable ASCII (digits, sign, decimal point, exponent,
// backslash separator, spaces, null padding); raw FL/FD bytes generally are
// not. This lets us auto-detect the encoding without trusting a VR field, which
// dcmjs drops when a value is delivered as bulkdata.
function isPrintableNumeric(bytes: Uint8Array): boolean {
  if (bytes.length === 0) {
    return false;
  }
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    const isDigit = b >= 0x30 && b <= 0x39; // 0-9
    const isAllowed =
      b === 0x2b || // +
      b === 0x2d || // -
      b === 0x2e || // .
      b === 0x45 || // E
      b === 0x65 || // e
      b === 0x5c || // backslash (multi-value separator)
      b === 0x20 || // space (padding)
      b === 0x00; // null (padding)
    if (!isDigit && !isAllowed) {
      return false;
    }
  }
  return true;
}

function decodeText(bytes: Uint8Array): number | undefined {
  // `String.trim()` strips ASCII/Unicode whitespace but NOT NUL (0x00), which
  // `isPrintableNumeric` treats as valid padding, so strip NULs explicitly -
  // otherwise a NUL-padded value like "0.00038\0" survives as NaN.
  const text = new TextDecoder().decode(bytes).replace(/\0+/g, '').trim();
  // DS/IS may be multi-valued (backslash-delimited); take the first value.
  const first = text.split('\\')[0].trim();
  if (!first) {
    return undefined;
  }
  const n = Number(first);
  return Number.isFinite(n) ? n : undefined;
}

function decodeBinaryFloat(bytes: Uint8Array): number | undefined {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let n: number | undefined;
  if (bytes.byteLength === 4) {
    n = dv.getFloat32(0, /* littleEndian */ true);
  } else if (bytes.byteLength === 8) {
    n = dv.getFloat64(0, /* littleEndian */ true);
  }
  return n !== undefined && Number.isFinite(n) ? n : undefined;
}

/**
 * Decodes a bulkdata buffer into a single number. The VR is not available on a
 * naturalized bulkdata value (dcmjs drops it), so the encoding is auto-detected:
 * printable-ASCII payloads are decoded as DS/IS text, otherwise the bytes are
 * read as little-endian IEEE-754 (FL = 4 bytes, FD = 8 bytes).
 */
export function decodeNumericBulkData(raw: unknown): number | undefined {
  const bytes = toUint8(raw);
  if (!bytes || bytes.byteLength === 0) {
    return undefined;
  }
  if (isPrintableNumeric(bytes)) {
    return decodeText(bytes);
  }
  return decodeBinaryFloat(bytes) ?? decodeText(bytes);
}

async function resolveValue(value, format: ResolvedBulkDataTag['format']) {
  // A previous request may have cached the buffer in Value.
  let buffer = value.Value;
  if (buffer == null && typeof value.InlineBinary === 'string') {
    buffer = Uint8Array.from(atob(value.InlineBinary), char => char.charCodeAt(0));
  }
  if (buffer == null && typeof value.retrieveBulkData === 'function') {
    buffer = await value.retrieveBulkData();
  }
  if (format === 'text') {
    const bytes = toUint8(buffer);
    return bytes?.length
      ? new TextDecoder('latin1').decode(bytes).replace(/[\0 ]+$/, '') || undefined
      : undefined;
  }
  return decodeNumericBulkData(buffer);
}

/**
 * The place of a registered tag in an instance: with a creator, the element of
 * that creator (the dcmjs 1.0 block or the hex-key form, see `findPrivateTag`);
 * otherwise, or when the creator is absent, the hex key in either casing.
 * With a creator, the hex key must be an own enumerable key: a dcmjs 1.0
 * private block also defines a non-enumerable hex alias, and that block can
 * belong to a different creator. Returns `undefined` when there is no place.
 */
function locateTag(instance, tag: string, creator?: string): PrivateTagLocation | undefined {
  const location = creator && findPrivateTag(instance, tag.slice(0, 4), creator, tag.slice(6, 8));
  if (location) {
    return location;
  }
  const key = tag in instance ? tag : tag.toLowerCase();
  if (creator && !Object.prototype.propertyIsEnumerable.call(instance, key)) {
    return undefined;
  }
  return { container: instance, key };
}

async function resolveInstance(instance): Promise<void> {
  if (!instance) {
    return;
  }

  await Promise.all(
    [...resolvedBulkDataTags].map(async ([tag, { creator, format }]) => {
      const location = locateTag(instance, tag, creator);
      if (!location) {
        return;
      }
      const { container, key } = location;
      const value = container[key];
      // Inline (already a number) or absent: nothing to resolve.
      if (value == null || typeof value !== 'object') {
        return;
      }
      try {
        const resolved = await resolveValue(value, format);
        if (resolved !== undefined) {
          container[key] = resolved;
        }
      } catch (error) {
        console.warn(`resolveBulkDataTags: failed to resolve tag ${tag}`, error);
      }
    })
  );
}

/**
 * Resolves the registered bulkdata tags across a set of naturalized
 * instances, mutating them in place.
 */
export async function resolveBulkDataTags(instances): Promise<void> {
  if (!Array.isArray(instances) || !instances.length) {
    return;
  }
  await Promise.all(instances.map(resolveInstance));
}

export default resolveBulkDataTags;
