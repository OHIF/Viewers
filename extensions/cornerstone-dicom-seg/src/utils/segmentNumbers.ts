/**
 * SEG segment numbers, and the labels a SEG is read into.
 *
 * Cornerstone 6.0 reads a SEG into 8-bit labelmap frames: the adapter makes
 * them with `createAndCacheDerivedLabelmapImage`, which is always a
 * `Uint8Array`. A segment number above 255 would wrap there, and the 6.0
 * adapter reads the overlapping segments of a BINARY SEG as the numbers 1 to
 * the count of its segments, which drops a sparse number. So a SEG is read
 * into labels: each segment under a label of 1 to 255, in reads of at most
 * 255 segments. Each read gives its own labelmap layers, and the segmentation
 * binds every segment number to its layer and label, so the segment keeps its
 * number whatever its label.
 */

type Item = Record<string, unknown>;

/** A naturalized sequence: an array, one item, or absent. */
const asArray = (value: unknown): Item[] =>
  value == null ? [] : ((Array.isArray(value) ? value : [value]) as Item[]);

const toNumber = (value: unknown): number => Number(Array.isArray(value) ? value[0] : value);

/** The labels one 8-bit labelmap layer holds. */
const LABELS_PER_READ = 255;

/** SegmentNumber is a US. */
const MAX_SEGMENT_NUMBER = 65535;

/**
 * DICOM PS3.3 C.8.20.2.4 gives no label special meaning unless it is
 * PixelPaddingValue. Cornerstone reserves zero, so give a real segment zero
 * a free positive index. Decode using the original numbers, then bind those
 * labels to the indices used by the viewer. Never mutate the source instance.
 */
export function indexSegments(instance: Item, isLabelmap: boolean, what = 'This SEG') {
  const padding =
    isLabelmap && instance.PixelPaddingValue != null
      ? toNumber(instance.PixelPaddingValue)
      : undefined;
  if (
    padding !== undefined &&
    (!Number.isInteger(padding) || padding < 0 || padding > MAX_SEGMENT_NUMBER)
  ) {
    throw new Error(what + ' has an invalid PixelPaddingValue.');
  }

  const items = new Map<number, Item>();
  for (const segment of asArray(instance.SegmentSequence)) {
    const number = toNumber(segment?.SegmentNumber);
    if (
      segment?.SegmentNumber == null ||
      !Number.isInteger(number) ||
      number < (isLabelmap ? 0 : 1) ||
      number > MAX_SEGMENT_NUMBER
    ) {
      throw new Error(
        what + ' has the invalid SegmentNumber ' + String(segment?.SegmentNumber) + '.'
      );
    }
    if (items.has(number)) {
      throw new Error(what + ' has two segments numbered ' + number + '.');
    }
    items.set(number, segment);
  }

  const background = padding === undefined ? undefined : items.get(padding);
  if (padding !== undefined) {
    items.delete(padding);
  }
  const segmentNumbers = [...items.keys()].sort((a, b) => a - b);
  let zeroIndex = 0;
  const zero = items.get(0);
  if (zero) {
    items.delete(0);
    zeroIndex = 1;
    while (items.has(zeroIndex)) {
      zeroIndex++;
    }
    if (zeroIndex > MAX_SEGMENT_NUMBER) {
      throw new Error(what + ' has more than 65535 foreground segments.');
    }
    items.set(zeroIndex, zero);
  }
  return { segmentNumbers, items, zeroIndex, padding, background };
}

function referencedSegmentNumber(sequence: unknown): number | undefined {
  const [item] = asArray(sequence);
  if (item?.ReferencedSegmentNumber == null) {
    return undefined;
  }
  const number = toNumber(item.ReferencedSegmentNumber);
  return Number.isFinite(number) ? number : undefined;
}

/**
 * The segment number of a frame of a BINARY or FRACTIONAL SEG: the one of its
 * own SegmentIdentificationSequence, else the shared one, as the adapter
 * reads it.
 */
export function getFrameSegmentNumber(instance: Item, frameIndex: number): number | undefined {
  const frame = asArray(instance.PerFrameFunctionalGroupsSequence)[frameIndex];
  const own = referencedSegmentNumber(frame?.SegmentIdentificationSequence);
  if (own !== undefined) {
    return own;
  }
  const [shared] = asArray(instance.SharedFunctionalGroupsSequence);
  return referencedSegmentNumber(shared?.SegmentIdentificationSequence);
}

/**
 * The reads of a SEG: for each, the label of each segment number it reads.
 *
 * The labels are the segment numbers when they all fit in 8 bits and, for a
 * BINARY SEG (`contiguous`), run from 1 without a gap. Else each read takes
 * the next 255 numbers, ascending, under the labels 1, 2, 3 and so on.
 */
export function planSegmentLabels(
  segmentNumbers: number[],
  { contiguous }: { contiguous: boolean }
): Map<number, number>[] {
  const asNumbers =
    segmentNumbers.every(number => number > 0 && number <= LABELS_PER_READ) &&
    (!contiguous || segmentNumbers.every((number, index) => number === index + 1));
  if (asNumbers) {
    return [new Map(segmentNumbers.map(number => [number, number]))];
  }
  const reads: Map<number, number>[] = [];
  for (let start = 0; start < segmentNumbers.length; start += LABELS_PER_READ) {
    const numbers = segmentNumbers.slice(start, start + LABELS_PER_READ);
    reads.push(new Map(numbers.map((number, index) => [number, index + 1])));
  }
  return reads;
}

function relabelIdentification(sequence: unknown, labels: Map<number, number>) {
  const [item] = asArray(sequence);
  const number = referencedSegmentNumber(item);
  if (number === undefined) {
    return sequence;
  }
  return { ...item, ReferencedSegmentNumber: labels.get(number) ?? 0 };
}

function relabelFunctionalGroup(group: Item | undefined, labels: Map<number, number>) {
  if (!group?.SegmentIdentificationSequence) {
    return group;
  }
  return {
    ...group,
    SegmentIdentificationSequence: relabelIdentification(
      group.SegmentIdentificationSequence,
      labels
    ),
  };
}

/**
 * A copy of the SEG metadata for one read: the segments of the read, each
 * numbered with its label, and each frame naming the label of its segment, or
 * 0 for a segment the read leaves out, which no read takes. The other items
 * are shared with `instance`, which is not changed.
 */
export function relabelSegMetadata(instance: Item, labels: Map<number, number>): Item {
  const segments = asArray(instance.SegmentSequence)
    .filter(segment => labels.has(toNumber(segment.SegmentNumber)))
    .map(segment => ({ ...segment, SegmentNumber: labels.get(toNumber(segment.SegmentNumber)) }));
  const frames = instance.PerFrameFunctionalGroupsSequence;
  const shared = instance.SharedFunctionalGroupsSequence;
  return {
    ...instance,
    SegmentSequence: segments,
    PerFrameFunctionalGroupsSequence:
      frames == null ? frames : asArray(frames).map(frame => relabelFunctionalGroup(frame, labels)),
    SharedFunctionalGroupsSequence: Array.isArray(shared)
      ? shared.map(group => relabelFunctionalGroup(group, labels))
      : relabelFunctionalGroup(shared as Item | undefined, labels),
  };
}

/**
 * The label of each voxel value of a LABELMAP SEG in one read: the label of
 * a segment of the read, 0 for a segment of another read, and -1 for a value
 * that no segment declares.
 */
export function createLabelLookup(
  segmentNumbers: number[],
  labels: Map<number, number>,
  padding = 0
): Int16Array {
  const lookup = new Int16Array(Math.max(padding, segmentNumbers.at(-1) ?? 0) + 1).fill(-1);
  lookup[padding] = 0;
  segmentNumbers.forEach(number => {
    lookup[number] = labels.get(number) ?? 0;
  });
  return lookup;
}

/**
 * A LABELMAP frame with each voxel value replaced by its label (see
 * {@link createLabelLookup}). A value that no segment declares is 0, and is
 * added to `undeclared`.
 */
export function relabelFrame(
  pixelData: ArrayLike<number>,
  lookup: Int16Array,
  undeclared?: Set<number>
): Uint8Array {
  const labels = new Uint8Array(pixelData.length);
  for (let i = 0; i < pixelData.length; i++) {
    const value = pixelData[i];
    const label = lookup[value] ?? -1;
    if (label > 0) {
      labels[i] = label;
    } else if (label < 0) {
      undeclared?.add(value);
    }
  }
  return labels;
}
