import { dicomlabToRGB } from './dicomlabToRGB';

/**
 * The DICOM attributes of a SEG segment, kept with the segment loaded from it
 * and written back when it is stored again.
 */

type Item = Record<string, unknown>;

/**
 * The key of a segment's `cachedStats` that keeps the attributes of the SEG
 * segment it was loaded from (see {@link readSegmentAttributes}). A working
 * copy copies `cachedStats`, so an edited copy keeps them too.
 */
export const SEG_SEGMENT_ATTRIBUTES = 'segSegmentAttributes';

/**
 * The key of a segment's `cachedStats` that keeps, for a segment loaded as
 * AUTOMATIC, the digest of the voxels it was loaded with (see
 * `createVoxelDigests`). A working copy copies it with `cachedStats`, so an
 * export of the copy can tell whether the voxels changed since.
 */
export const SEG_SEGMENT_VOXELS = 'segSegmentVoxels';

/** The attributes that the segment row holds itself: its number and label. */
const ROW_ATTRIBUTES = ['SegmentNumber', 'SegmentLabel'];

/** A DICOM keyword: not a dcmjs field such as `_vrMap`, not a private tag. */
const isKeyword = (key: string) => /^[A-Z][A-Za-z0-9]*$/.test(key);

/** Binary data, which a segment item does not hold and is not kept. */
const isBinary = (value: unknown) => ArrayBuffer.isView(value) || value instanceof ArrayBuffer;

/** The Segment Algorithm Type of an item, in capitals. */
const algorithmTypeOf = (item: Item | undefined) =>
  String([item?.SegmentAlgorithmType].flat()[0] ?? '').toUpperCase();

/** A copy of the standard attributes of a value, nested sequences included. */
function copyAttributes(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(copyAttributes);
  }
  if (value && typeof value === 'object') {
    const copy: Item = {};
    for (const [key, item] of Object.entries(value)) {
      if (isKeyword(key) && !isBinary(item)) {
        copy[key] = copyAttributes(item);
      }
    }
    return copy;
  }
  return value;
}

/**
 * The attributes of a SegmentSequence item to keep with the segment loaded
 * from it: every standard attribute (the coded category, type and anatomic
 * region, the algorithm, the tracking identifiers, the description) but the
 * number and the label. Keep the full CIELab value for colors outside the RGB gamut.
 */
export function readSegmentAttributes(item: Item): Item {
  const attributes = copyAttributes(item) as Item;
  ROW_ATTRIBUTES.forEach(key => delete attributes[key]);
  return attributes;
}

/**
 * The SegmentSequence item that a segment is written with: `item`, the one
 * made for it, with its original codes and tracking information.
 */
export function withSegmentAttributes(item: Item, segment: unknown): Item {
  const attributes = (segment as { cachedStats?: Item } | undefined)?.cachedStats?.[
    SEG_SEGMENT_ATTRIBUTES
  ];
  if (!item || !attributes || typeof attributes !== 'object') {
    return item;
  }
  const written: Item = { ...item, ...(copyAttributes(attributes) as Item) };
  ROW_ATTRIBUTES.forEach(key => {
    if (key in item) {
      written[key] = item[key];
    } else {
      delete written[key];
    }
  });
  const originalLab = (attributes as Item).RecommendedDisplayCIELabValue;
  const rgb = (segment as { color?: number[] }).color;
  // CIELab -> 8-bit RGB loses precision, and out-of-gamut colors are clipped.
  // Only write the converted color if the user actually changed it.
  if (
    Array.isArray(originalLab) &&
    (!rgb || !dicomlabToRGB(originalLab).every((value, channel) => value === rgb[channel]))
  ) {
    written.RecommendedDisplayCIELabValue = item.RecommendedDisplayCIELabValue;
  }
  // A SEG that named no algorithm for a manual segment gets none.
  // A missing source algorithm must never inherit the viewer's drawing tool.
  if (!(attributes as Item).SegmentAlgorithmName) {
    if (['AUTOMATIC', 'SEMIAUTOMATIC'].includes(algorithmTypeOf(written))) {
      written.SegmentAlgorithmName = 'Unspecified';
    } else {
      delete written.SegmentAlgorithmName;
    }
  }
  return written;
}

/** Whether a SegmentSequence item says that an algorithm made the segment without a user. */
export const isAutomatic = (item: Item | undefined) => algorithmTypeOf(item) === 'AUTOMATIC';

/** The digest of the voxels that a segment loaded as AUTOMATIC was loaded with. */
export function getLoadedVoxels(segment: unknown): string | undefined {
  const voxels = (segment as { cachedStats?: Item } | undefined)?.cachedStats?.[SEG_SEGMENT_VOXELS];
  return typeof voxels === 'string' ? voxels : undefined;
}

/**
 * The item of a loaded segment whose voxels changed since it was loaded. An
 * AUTOMATIC segment is now SEMIAUTOMATIC, "calculated with user assistance"
 * (PS3.3 C.8.20.4): it keeps the name of its algorithm, which SEMIAUTOMATIC
 * requires, and its other attributes, which say what it is. Another item is
 * returned as it is.
 */
export function asEditedSegment(item: Item): Item {
  return isAutomatic(item) ? { ...item, SegmentAlgorithmType: 'SEMIAUTOMATIC' } : item;
}
