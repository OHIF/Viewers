import type { Types as csTypes } from '@cornerstonejs/core';
import {
  annotation as cstAnnotation,
  segmentation as cstSegmentation,
  utilities as cstUtils,
  type Types as cstTypes,
} from '@cornerstonejs/tools';
import { vec3 } from 'gl-matrix';

import { contourKey, type RTContourProvenance, type RTROIProvenance } from './rtStructProvenance';

/**
 * Tells the contours that nobody edited, by comparing what Cornerstone holds
 * now with what it held right after the import.
 *
 * Neither the file nor an export can tell. An import moves a rounded contour
 * onto its slice, and joins the rings of a CLOSEDPLANAR_XOR ROI into regions
 * with holes, in an order of its own. An export rounds to four decimals,
 * shortens very long contours and unites the regions of an ROI with a hole.
 *
 * So a line is looked up by its points and its image, never by its position in
 * a list. Where two lines could be the same contour, neither is taken for it.
 */

type Point3 = csTypes.Point3;

/** The outline of a contour, or a hole in one. */
type Line = {
  points: Point3[];
  closed: boolean;
  /** The image that the contour names, or that Cornerstone holds it on. */
  imageId?: string;
};

export type HeldLine = Line & {
  viewPlaneNormal?: Point3;
  /** Its geometry and image, and whether it is a hole. */
  key: string;
};

/** The lines of a segment. */
export type SegmentLines = {
  /** As Cornerstone holds them. */
  held: HeldLine[];
  /** As the RTSTRUCT writer reads them, with the regions of an ROI united. */
  written: HeldLine[];
};

/**
 * How far an import moves a contour along the normal of its slice: at most
 * 0.092 mm, for a file with tenths of a millimetre on a tilted series.
 */
const MAX_IMPORT_SHIFT = 0.1;

/** What the key of a hole starts with. */
const HOLE = 'hole ';

function getContours(segmentationId: string, segmentIndex: number): cstTypes.Annotation[] {
  const uids = cstSegmentation.utilities
    .getAnnotationsUIDMapFromSegmentation(segmentationId)
    ?.get(segmentIndex);
  return [...(uids ?? [])]
    .map(uid => cstAnnotation.state.getAnnotation(uid))
    .filter(annotation => annotation?.data.contour);
}

/** The lines of a segment, as Cornerstone holds and writes them now. */
export function getSegmentLines(segmentationId: string, segmentIndex: number): SegmentLines {
  const contours = getContours(segmentationId, segmentIndex);
  const held = contours.flatMap(linesOf);
  const written = cstUtils.contours.AnnotationToPointData.prepareContours(contours);
  return { held, written: written === contours ? held : written.flatMap(linesOf) };
}

function linesOf({ data, metadata }: cstTypes.Annotation): HeldLine[] {
  const { polyline, holes } = data.contour;
  const { referencedImageId: imageId, viewPlaneNormal } = metadata;
  const line = (points: Point3[], closed: boolean, role = ''): HeldLine => ({
    points,
    closed,
    imageId,
    viewPlaneNormal,
    key: `${role}${contourKey(points, closed)} ${imageId ?? ''}`,
  });
  return [
    line(polyline, data.contour.closed !== false),
    ...(holes ?? []).map(hole => line(hole.polyline, true, HOLE)),
  ];
}

/**
 * Notes in the provenance of an ROI which line Cornerstone holds for each
 * stored contour. Call it right after the import, before anyone can edit.
 *
 * @param stored - the contours of the file, in the order of `provenance.contours`
 */
export function noteImportedLines(
  segmentationId: string,
  provenance: RTROIProvenance,
  stored: { points: Point3[]; type: string; referencedImageId?: string }[]
): void {
  const held = getContours(segmentationId, provenance.segmentIndex).flatMap(linesOf);
  const contours = provenance.contours.map((_, index) => {
    const { points, type, referencedImageId } = stored[index];
    return { points, closed: type !== 'OPEN_PLANAR', imageId: referencedImageId };
  });
  const pairs = pairLines(contours, held);
  provenance.contours.forEach((contour, index) => {
    contour.key = pairs.get(contours[index])?.key;
  });
  const paired = new Set(pairs.values());
  provenance.unpairedKeys = held.filter(line => !paired.has(line)).map(line => line.key);
}

/**
 * Whether an ROI had a hole when it was imported. The contour type of the file
 * does not tell: CLOSEDPLANAR_XOR rings that do not lie in one another have none.
 * Ask it after `noteImportedLines`.
 */
export function wasImportedWithHole({ contours, unpairedKeys }: RTROIProvenance): boolean {
  return [...contours.map(({ key }) => key), ...(unpairedKeys ?? [])].some(key =>
    key?.startsWith(HOLE)
  );
}

/**
 * Compares a segment with its import.
 *
 * @returns `changed`: whether a line was edited, added or removed since the
 *   import; `takeContour`: the stored contour that an item of the written
 *   ContourSequence still is, if any. It gives each contour once, and none for
 *   lines that differ only in digits that the writer drops.
 */
export function compareWithImport(
  provenance: RTROIProvenance | undefined,
  { held, written }: SegmentLines
) {
  const imported = new Map<string, (RTContourProvenance | undefined)[]>();
  provenance?.contours.forEach(contour => contour.key && push(imported, contour.key, contour));
  provenance?.unpairedKeys?.forEach(key => push(imported, key, undefined));

  const contours = new Map<HeldLine, RTContourProvenance>();
  let changed = false;
  for (const line of held) {
    const same = imported.get(line.key);
    if (!same?.length) {
      changed = true;
      continue;
    }
    contours.set(line, same.shift());
  }
  changed ||= [...imported.values()].some(missing => missing.length > 0);

  const heldLineOf = written === held ? undefined : pairLines(written, held);
  const waiting = new Map<string, { contour?: RTContourProvenance; line: HeldLine }[]>();
  for (const line of written) {
    const contour = contours.get(heldLineOf ? heldLineOf.get(line) : line);
    push(waiting, writtenKey(line), { contour, line });
  }
  return {
    changed,
    takeContour(points: Point3[], closed: boolean, imageId?: string) {
      const same = waiting.get(contourKey(points, closed)) ?? [];
      const [first, ...others] = same.filter(
        ({ line }) => !imageId || !line.imageId || line.imageId === imageId
      );
      if (!first || others.some(({ line }) => line.key !== first.line.key)) {
        return undefined;
      }
      same.splice(same.indexOf(first), 1);
      return first.contour;
    },
  };
}

/** The key of the coordinates that the writer gives a line. */
function writtenKey({ points, closed }: HeldLine): string {
  const { ContourData } = cstUtils.contours.AnnotationToPointData.contourData(points, closed);
  const values = ContourData.map(Number);
  return contourKey(
    Array.from({ length: values.length / 3 }, (_, i) => values.slice(3 * i, 3 * i + 3)),
    closed
  );
}

/**
 * Pairs lines with the held lines that they are. The lines of one image go
 * first, and there the same coordinates before a shift along the normal. A line
 * can also be held on another image than it names, because an import corrects a
 * wrong reference. Each step pairs only what it can tell apart, and leaves the
 * rest unpaired.
 */
function pairLines<T extends Line>(lines: T[], held: HeldLine[]): Map<T, HeldLine> {
  const keys = new Map<Line, string>();
  [...lines, ...held].forEach(line => keys.set(line, contourKey(line.points, line.closed)));
  const identical = (a: T, b: HeldLine) => keys.get(a) === keys.get(b);
  const sameImage = (a: T, b: HeldLine) => !a.imageId || a.imageId === b.imageId;

  const pairs = new Map<T, HeldLine>();
  for (const fits of [
    (a: T, b: HeldLine) => sameImage(a, b) && identical(a, b),
    (a: T, b: HeldLine) => sameImage(a, b) && isShifted(a, b),
    identical,
    isShifted,
  ]) {
    const taken = new Set(pairs.values());
    const free = held.filter(line => !taken.has(line));
    const open = lines.filter(line => !pairs.has(line));
    if (!free.length || !open.length) {
      break;
    }
    const candidates = new Map(open.map(line => [line, free.filter(other => fits(line, other))]));
    const claims = new Map<string, T[]>();
    candidates.forEach((others, line) =>
      new Set(others.map(other => other.key)).forEach(key => push(claims, key, line))
    );
    candidates.forEach((others, line) => {
      const [first] = others;
      const claimants = first && claims.get(first.key);
      // Repeated contours are alike in every point, so any of them will do.
      if (
        first &&
        others.every(other => other.key === first.key) &&
        claimants.every(
          other => keys.get(other) === keys.get(line) && other.imageId === line.imageId
        )
      ) {
        const other = others[claimants.indexOf(line)];
        if (other) {
          pairs.set(line, other);
        }
      }
    });
  }
  return pairs;
}

/** Whether a closed line has the shape of a held one, at most MAX_IMPORT_SHIFT beside its plane. */
function isShifted(line: Line, held: HeldLine): boolean {
  const { viewPlaneNormal: normal } = held;
  if (
    !normal ||
    !line.closed ||
    !held.closed ||
    line.points.some(
      point =>
        Math.abs(vec3.dot(normal, point) - vec3.dot(normal, held.points[0])) > MAX_IMPORT_SHIFT
    )
  ) {
    return false;
  }
  const axis: Point3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = vec3.cross(vec3.create(), axis, normal);
  const v = vec3.cross(vec3.create(), normal, u);
  const inPlane = (points: Point3[]) =>
    points
      .map((point): csTypes.Point2 => [vec3.dot(point, u), vec3.dot(point, v)])
      // A repeated point is no vertex. Joining regions drops it.
      .filter(([x, y], i, all) => {
        const [previousX, previousY] = all.at(i - 1);
        return all.length === 1 || x !== previousX || y !== previousY;
      });
  return cstUtils.math.polyline.arePolylinesIdentical(inPlane(line.points), inPlane(held.points));
}

function push<K, V>(lists: Map<K, V[]>, key: K, value: V): void {
  const list = lists.get(key);
  if (list) {
    list.push(value);
  } else {
    lists.set(key, [value]);
  }
}
