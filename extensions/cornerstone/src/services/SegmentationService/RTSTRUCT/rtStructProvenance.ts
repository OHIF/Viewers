import dcmjs from 'dcmjs';

/**
 * What a loaded RTSTRUCT says about its ROIs and contours beyond what
 * Cornerstone keeps, held with the segmentation so that saving it again
 * writes the same structure set.
 *
 * Cornerstone keeps an ROI as a segment (its index, label and color) and its
 * contours as annotations (their points, and the image each is drawn on).
 * The rest of the DICOM ROI is provenance:
 *
 * - the ROI Number as stored, which can be 0 or out of the segment range;
 * - the StructureSetROISequence, ROIContourSequence and
 *   RTROIObservationsSequence attributes of the ROI (generation algorithm,
 *   interpreted type, interpreter, codes, physical properties, ...);
 * - for each contour, the ContourSequence attributes that the points do not
 *   carry (ContourImageSequence, ContourNumber, AttachedContours, ...) with a
 *   key of the line that Cornerstone holds for it, so a save can tell an
 *   unchanged contour from an edited or new one (see `heldContours`);
 * - the contours that OHIF does not give to Cornerstone (POINT,
 *   OPEN_NONPLANAR): they are not shown, and a save writes them back as they
 *   were.
 *
 * The ROI provenance is a field of the segment, {@link RT_ROI_PROVENANCE},
 * so it follows the segment through edits: a duplicated segment has it too (as
 * a new ROI made from it, see `segmentIndex`), a deleted segment takes it
 * along. It is not in the segment's `cachedStats`, which
 * Cornerstone empties whenever a contour of the segment changes. The
 * structure set provenance is in the segmentation's `cachedStats` under
 * {@link RT_STRUCTURE_SET_PROVENANCE}.
 */

export type DicomItem = Record<string, unknown>;

/** The field of a segment that keeps the ROI it was loaded from. */
export const RT_ROI_PROVENANCE = 'rtROIProvenance';

/** The key of a segmentation's `cachedStats` that keeps the structure set it was loaded from. */
export const RT_STRUCTURE_SET_PROVENANCE = 'rtStructureSetProvenance';

/**
 * The contour types that OHIF gives to Cornerstone as annotations. Cornerstone
 * keeps the type of a POINT or OPEN_NONPLANAR contour too, but refuses it in an
 * ROI with a hole, so OHIF carries those itself.
 */
export const CORNERSTONE_CONTOUR_TYPES: ReadonlySet<string> = new Set([
  'CLOSED_PLANAR',
  'OPEN_PLANAR',
  'CLOSEDPLANAR_XOR',
]);

/** A contour that Cornerstone holds, as the RTSTRUCT stored it. */
export type RTContourProvenance = {
  /** Its position in the ROI's ContourSequence. */
  index: number;
  /**
   * The key of the line that Cornerstone holds for it since the import. Absent
   * when Cornerstone made other lines of it, or when it is not clear which one
   * it is.
   */
  key?: string;
  /** Its ContourSequence attributes but ContourData and NumberOfContourPoints. */
  attributes: DicomItem;
};

/** A contour that is not given to Cornerstone, kept to be written back as it was. */
export type RTCarriedContour = {
  /** Its position in the ROI's ContourSequence. */
  index: number;
  /** Its ContourSequence item, ContourData as numbers. */
  item: DicomItem;
};

export type RTROIProvenance = {
  /** The RTSTRUCT instance the ROI was read from. */
  SOPInstanceUID?: string;
  /**
   * The segment index the ROI was loaded as. A segment at another index with
   * this provenance (a duplicated segment) is a new ROI made from this one.
   */
  segmentIndex: number;
  /** ROI Number (3006,0022) as stored. */
  ROINumber: number;
  /** The position of the ROI in the structure set, which a save keeps. */
  position: number;
  /** ROI Name as stored: absent, empty or a name. */
  ROIName?: string;
  /** The segment label it was loaded with; another label is the user's name for it. */
  label: string;
  /** The RGB color it was loaded with. */
  color?: number[];
  /** StructureSetROISequence attributes but ROINumber and ROIName. */
  structureSetROI: DicomItem;
  /** ROIContourSequence attributes but ReferencedROINumber, ROIDisplayColor and ContourSequence. */
  roiContour: DicomItem;
  /** The RTROIObservationsSequence items of the ROI. */
  observations: DicomItem[];
  /** The contours that Cornerstone holds, in file order. */
  contours: RTContourProvenance[];
  /**
   * The keys of the imported lines without a stored contour of their own, such
   * as CLOSEDPLANAR_XOR rings that cross, which Cornerstone joins. They are no
   * edit.
   */
  unpairedKeys?: string[];
  /** The contours that are not given to Cornerstone, in file order. */
  carriedContours: RTCarriedContour[];
};

export type RTStructureSetProvenance = {
  SOPInstanceUID?: string;
  SeriesInstanceUID?: string;
  StudyInstanceUID?: string;
  /** As stored: the frames of reference with the studies, series and images the set names. */
  ReferencedFrameOfReferenceSequence: DicomItem[];
  /** The numbers of every ROI of the set; a new ROI of a save takes none of them. */
  ROINumbers: number[];
};

/** A naturalized sequence: an array, one item, or absent. */
export const asArray = <T = DicomItem>(value: unknown): T[] =>
  value == null ? [] : ((Array.isArray(value) ? value : [value]) as T[]);

const nameMap = dcmjs.data.DicomMetaDictionary.nameMap as Record<string, { vr: string }>;

const isBinary = (value: unknown) => ArrayBuffer.isView(value) || value instanceof ArrayBuffer;

/** A value that another request serves: it cannot be written as it is. */
const isUnresolved = (value: unknown) =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  ('BulkDataURI' in value || 'InlineBinary' in value);

function copyValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(copyValue);
  }
  if (value && typeof value === 'object') {
    return { ...(value as DicomItem) };
  }
  return value;
}

/**
 * A copy of the standard attributes of a naturalized DICOM item, nested
 * sequences included. Private and unknown keys, dcmjs fields such as
 * `_vrMap`, binary values and values that a bulk data request serves are
 * left out.
 */
export function copyDicomAttributes(item: unknown, omit: readonly string[] = []): DicomItem {
  const copy: DicomItem = {};
  if (!item || typeof item !== 'object') {
    return copy;
  }
  for (const [key, value] of Object.entries(item as DicomItem)) {
    const entry = nameMap[key];
    if (
      !entry ||
      omit.includes(key) ||
      value === undefined ||
      isBinary(value) ||
      isUnresolved(value)
    ) {
      continue;
    }
    copy[key] =
      entry.vr === 'SQ'
        ? asArray(value).map(sequenceItem => copyDicomAttributes(sequenceItem))
        : copyValue(value);
  }
  return copy;
}

/** A deep copy of provenance data, which is plain JSON-like data. */
export function copyProvenance<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(copyProvenance) as T;
  }
  if (value && typeof value === 'object' && !isBinary(value)) {
    return Object.fromEntries(
      Object.entries(value as DicomItem).map(([key, item]) => [key, copyProvenance(item)])
    ) as T;
  }
  return value;
}

const scratch = new Float64Array(1);
const bytes = new Uint8Array(scratch.buffer);

/** -0 is written as 0. */
const coordinate = (point: ArrayLike<number>, axis: number) => {
  const value = Number(point[axis]);
  return value === 0 ? 0 : value;
};

/** Orders two points by x, then y, then z. */
function comparePoints(a: ArrayLike<number>, b: ArrayLike<number>): number {
  for (let axis = 0; axis < 3; axis++) {
    const difference = coordinate(a, axis) - coordinate(b, axis);
    if (difference) {
      return difference;
    }
  }
  return 0;
}

/**
 * Where a closed ring's canonical order starts, and which way it goes: from
 * its least point, towards the lesser of that point's neighbours. A ring
 * read from another start or the other way round has the same order.
 */
function ringOrder(points: ArrayLike<ArrayLike<number>>, count: number) {
  let start = 0;
  for (let i = 1; i < count; i++) {
    if (comparePoints(points[i], points[start]) < 0) {
      start = i;
    }
  }
  const next = points[(start + 1) % count];
  const previous = points[(start - 1 + count) % count];
  return { start, step: comparePoints(previous, next) < 0 ? -1 : 1 };
}

/**
 * A key of a contour's geometry: whether it is closed, its point count and a
 * hash of its coordinates as doubles. A closed contour is keyed without a
 * last point that repeats its first, and alike from any vertex and either way
 * round, so an edit that is undone gives the same key.
 *
 * Compare only coordinates that Cornerstone holds. Those of the file and of an
 * export differ from them: an import moves a rounded contour onto its slice,
 * and an export writes four decimals.
 */
export function contourKey(points: ArrayLike<ArrayLike<number>>, closed: boolean): string {
  let count = points.length;
  if (closed && count > 1) {
    const first = points[0];
    const last = points[count - 1];
    if (first[0] === last[0] && first[1] === last[1] && first[2] === last[2]) {
      count--;
    }
  }
  const { start, step } = closed && count > 2 ? ringOrder(points, count) : { start: 0, step: 1 };
  // Two FNV-1a hashes with different offsets.
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < count; i++) {
    const point = points[(start + step * i + count) % count];
    for (let axis = 0; axis < 3; axis++) {
      scratch[0] = coordinate(point, axis);
      for (let k = 0; k < 8; k++) {
        a = Math.imul(a ^ bytes[k], 0x01000193);
        b = Math.imul(b ^ bytes[k], 0x01000193);
      }
    }
  }
  const hex = (value: number) => (value >>> 0).toString(16).padStart(8, '0');
  return `${closed ? 'C' : 'O'}${count}:${hex(a)}${hex(b)}`;
}

/** The provenance of the ROI that a segment was loaded from, if any. */
export function readROIProvenance(segment: unknown): RTROIProvenance | undefined {
  const provenance = (segment as DicomItem | undefined)?.[RT_ROI_PROVENANCE] as
    | RTROIProvenance
    | undefined;
  if (
    !provenance ||
    typeof provenance !== 'object' ||
    !Number.isInteger(provenance.ROINumber) ||
    !Number.isInteger(provenance.segmentIndex)
  ) {
    return undefined;
  }
  return provenance;
}

/** The provenance of the structure set that a segmentation was loaded from, if any. */
export function readStructureSetProvenance(
  segmentation: unknown
): RTStructureSetProvenance | undefined {
  const stats = (segmentation as { cachedStats?: DicomItem } | undefined)?.cachedStats;
  const provenance = stats?.[RT_STRUCTURE_SET_PROVENANCE] as RTStructureSetProvenance | undefined;
  return provenance && typeof provenance === 'object' ? provenance : undefined;
}
