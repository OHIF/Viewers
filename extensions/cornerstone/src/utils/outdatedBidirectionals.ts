import { annotation as cstAnnotation, SegmentBidirectionalTool } from '@cornerstonejs/tools';
import type { Types as cstTypes } from '@cornerstonejs/tools';

type Annotation = cstTypes.Annotation;
type Listener = (annotationUIDs: readonly string[]) => void;
type GetTextLines = (data: Annotation['data'], ...rest: unknown[]) => string[] | undefined;

/** What is known of a bidirectional since the shape of its segment changed. */
export type OutdatedMark = {
  /** Its points then. Others mean that the reader moved it since. */
  readonly points: readonly (readonly number[])[];
  /** The new shape was measured, and has other axes. */
  compared?: boolean;
  /** The points that are the axes of the new shape. They have no size until a pane draws them. */
  axes?: readonly (readonly number[])[];
  /**
   * An edit of several segments made the mark, and nobody knows yet whether this is one of them:
   * Cornerstone does not name them. The shape is that from before the edit. So is the mark, of a
   * line that had the axes of its segment and only waited to be drawn.
   */
  unsure?: { readonly before?: OutdatedMark; readonly shape?: SegmentShape };
};

/** What the statistics of a segment tell of its shape. */
export type SegmentShape = {
  voxels: number;
  center?: readonly number[];
  /** The dimension group that it is the shape of, where each group has its own. */
  group?: number;
};

/**
 * The bidirectionals of segments whose shape changed since they were measured. The
 * record is the key: its mark comes back with it on undo, and another record with
 * the same UID has none.
 */
const marks = new WeakMap<Annotation, OutdatedMark>();
const listeners = new Set<Listener>();
/** The record of a `data` object, which is all that Cornerstone gives to the text of a line. */
const recordOf = new WeakMap<Annotation['data'], Annotation>();
const withNote = new WeakSet<GetTextLines>();
/** The axes that Cornerstone found for a line. When it has others, the reader corrected it. */
const foundAxes = new WeakMap<Annotation, OutdatedMark['points']>();

const pointsOf = (record: Annotation) => record.data.handles.points.map(point => [...point]);
const isAt = (record: Annotation, points: OutdatedMark['points']) =>
  JSON.stringify(points) === JSON.stringify(pointsOf(record));

function tell(records: Annotation[]) {
  if (records.length) {
    const annotationUIDs = records.map(({ annotationUID }) => annotationUID);
    [...listeners].forEach(listener => listener(annotationUIDs));
  }
}

/**
 * Whether the shape of its segment changed since this bidirectional was measured. Also while it
 * has the new axes already, until Cornerstone has their length and width.
 */
export function isBidirectionalOutdated(annotationUID: string): boolean {
  const record = cstAnnotation.state.getAnnotation(annotationUID);
  return !!record && marks.has(record);
}

/** Tells which annotations became outdated or right again. Returns the unsubscribe. */
export function subscribeToOutdatedBidirectionals(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Whether the line with this `data` is outdated. Another record can have its UID or `data` by now. */
function isOutdatedData(data: Annotation['data']): boolean {
  const record = recordOf.get(data);
  return (
    record?.data === data &&
    marks.has(record) &&
    cstAnnotation.state.getAnnotation(record.annotationUID) === record
  );
}

/**
 * What the tool or a site writes at a line on the image, and after it a note while it is outdated.
 * Read at each drawing. A line without text stays without, and nothing is said twice.
 */
export function withOutdatedNote(getTextLines: GetTextLines, note: () => string): GetTextLines {
  if (withNote.has(getTextLines)) {
    return getTextLines;
  }
  const noted: GetTextLines = function (this: unknown, data, ...rest) {
    const lines = getTextLines.call(this, data, ...rest);
    return lines?.length && isOutdatedData(data) ? [...lines, note()] : lines;
  };
  withNote.add(noted);
  return noted;
}

/** Whether an outdated record has the axes of the new shape, and only has to be drawn. */
export function awaitsDrawing(record: Annotation): boolean {
  const axes = marks.get(record)?.axes;
  return !!axes && isAt(record, axes);
}

/** For the statistics handler: the stored bidirectionals whose new shape is still to be measured. */
export const getOutdatedBidirectionals = (): Annotation[] =>
  cstAnnotation.state
    .getAllAnnotations()
    .filter(
      record =>
        record.metadata?.toolName === SegmentBidirectionalTool.toolName &&
        marks.has(record) &&
        !awaitsDrawing(record)
    );

function mark(records: Annotation[], unsureOf?: (record: Annotation) => OutdatedMark['unsure']) {
  const added = records.filter(record => !marks.has(record));
  for (const record of records) {
    const unsure = unsureOf?.(record);
    marks.set(record, { points: pointsOf(record), ...(unsure && { unsure }) });
    recordOf.set(record.data, record);
  }
  tell(added);
}

/** For the statistics handler: the shape that these measure has changed, now. */
export const markOutdated = (records: Annotation[]): void => mark(records);

/**
 * For the statistics handler: the shape that these measure may have changed, now. `shapeOf` gives
 * the one from before, if it is known. After several such edits, the one from before them all
 * counts. A line that was outdated already stays so, whatever this edit changed.
 */
export const markUnsure = (
  records: Annotation[],
  shapeOf: (record: Annotation) => SegmentShape | undefined
): void =>
  mark(records, record => {
    const before = marks.get(record);
    return before && !awaitsDrawing(record) ? before.unsure : { before, shape: shapeOf(record) };
  });

/**
 * For the statistics handler: the shape of a segment was measured after an edit that did not name
 * it. A line of the same shape is again what it was before that edit.
 */
export function settleUnsure(record: Annotation, isChanged: boolean): void {
  const current = marks.get(record);
  if (!current?.unsure) {
    return;
  }
  const { before } = current.unsure;
  if (isChanged) {
    delete current.unsure;
  } else if (before) {
    marks.set(record, before);
    // A pane can have drawn it meanwhile.
    settleMeasured(record);
  } else {
    marks.delete(record);
    tell([record]);
  }
}

/** For the handler of the annotations: a new line has the axes that Cornerstone found. */
export function noteFoundAxes(record: Annotation): void {
  // An undo brings a line back as the reader left it.
  if (!foundAxes.has(record)) {
    foundAxes.set(record, pointsOf(record));
  }
}

/**
 * Whether the reader corrected a line of which nobody knows whether its segment changed. New axes
 * would drop the correction, perhaps for nothing, so only the reader may ask for them.
 */
export function isKeptForReader(record: Annotation): boolean {
  const found = foundAxes.get(record);
  return !!marks.get(record)?.unsure && !!found && !isAt(record, found);
}

export const getOutdatedMark = (record: Annotation): OutdatedMark | undefined => marks.get(record);

/**
 * For the handler of the annotations: Cornerstone may have measured this one. It is right
 * again when that is so for the axes of the new shape. A result for other points is none.
 */
export function settleMeasured(record: Annotation): void {
  const { annotationUID } = record;
  if (
    awaitsDrawing(record) &&
    cstAnnotation.state.getAnnotation(annotationUID) === record &&
    cstAnnotation.get(annotationUID)?.getMeasurements().length
  ) {
    marks.delete(record);
    tell([record]);
  }
}

/**
 * For the commands: the shape that `mark` tells of was measured, and the record has its
 * axes now or not. Nothing happens when the shape changed again meanwhile: that is another mark.
 */
export function settleOutdated(record: Annotation, mark: OutdatedMark, hasAxes: boolean): void {
  if (marks.get(record) !== mark) {
    return;
  }
  if (hasAxes) {
    mark.axes = pointsOf(record);
    foundAxes.set(record, mark.axes);
    // Those of the segment as it is now, whichever the edit changed.
    delete mark.unsure;
    // A pane can have drawn them already.
    settleMeasured(record);
  } else {
    mark.compared = true;
  }
}
