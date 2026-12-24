/**
 * The RTSTRUCT that a contour segmentation is saved as: Cornerstone's
 * writer makes it from the segments and their contours, then this writes
 * back what the RTSTRUCT that the segmentation was loaded from said (the
 * provenance that the import keeps, see `rtStructProvenance` of the
 * segmentation service):
 *
 * - each ROI under the number it was loaded with (0 included), in the order
 *   it was loaded in, with its StructureSetROISequence, ROIContourSequence
 *   and RTROIObservationsSequence attributes; a new ROI gets a number that no
 *   ROI of the loaded set had;
 * - each contour that nobody changed with its ContourSequence attributes as
 *   stored (ContourImageSequence, ContourNumber, ...), told from an edited or
 *   new contour by the line that Cornerstone holds for it (see
 *   `heldContours`); an edited or new contour names the image that Cornerstone
 *   holds it on, when it lies on that image;
 * - the contours that OHIF did not give to Cornerstone, as they were;
 * - the ROIs without contours;
 * - the frames of reference, studies, series and images that the loaded set
 *   named, with the images of the new contours added.
 *
 * Whatever describes an ROI's geometry no longer holds once its contours
 * change: such an ROI loses ROIVolume and ROIDateTime, and an AUTOMATIC
 * generation algorithm becomes SEMIAUTOMATIC. Its closed contours then get the
 * type that Cornerstone writes for the ROI as it is now, because
 * CLOSEDPLANAR_XOR holds for a whole ROI or not at all (PS3.3 C.8.8.6.1). So do
 * those of an ROI with contours that OHIF did not give to Cornerstone: a file
 * can call rings CLOSEDPLANAR_XOR that have no hole, and beside a marker only
 * CLOSED_PLANAR is allowed. An ROI with a hole and a marker cannot be written.
 *
 * The coordinates of a contour that Cornerstone holds are written as it holds
 * them: on their slice, with four decimals.
 */
import dcmjs from 'dcmjs';

import {
  compareWithImport,
  wasImportedWithHole,
  type SegmentLines,
} from '../../../cornerstone/src/services/SegmentationService/RTSTRUCT/heldContours';
import {
  asArray,
  copyProvenance,
  readROIProvenance,
  readStructureSetProvenance,
  type DicomItem,
  type RTROIProvenance,
} from '../../../cornerstone/src/services/SegmentationService/RTSTRUCT/rtStructProvenance';

type Point3 = [number, number, number];

type ImagePlane = {
  imagePositionPatient?: number[];
  rowCosines?: number[];
  columnCosines?: number[];
  imageOrientationPatient?: number[];
  sliceThickness?: number;
};

export type RTStructExportContext = {
  /** The image id that an image reference names, if known. */
  imageIdOf: (reference: DicomItem) => string | undefined;
  /** The plane of an image id. */
  planeOf: (imageId: string) => ImagePlane | undefined;
  /** The lines of a segment, which the dataset was written from. */
  linesOf: (segmentIndex: number) => SegmentLines;
};

type SegmentLike = { label?: string; color?: number[]; cachedStats?: Record<string, unknown> };

export type RTStructSegmentation = {
  segments: Record<number, SegmentLike | undefined>;
  segmentOrder?: number[];
  cachedStats?: Record<string, unknown>;
  source?: { FrameOfReferenceUID?: string };
};

const integerOf = (value: unknown): number | undefined => {
  const first = Array.isArray(value) ? value[0] : value;
  if (first === undefined || first === null || first === '') {
    return undefined;
  }
  const number = Number(first);
  return Number.isSafeInteger(number) ? number : undefined;
};

const uidOf = (value: unknown): string | undefined => {
  const uid = Array.isArray(value) ? value[0] : value;
  return typeof uid === 'string' && uid ? uid : undefined;
};

/** DICOM DS of a stored coordinate, with every digit that its 16 characters hold. */
function decimalString(value: number): string {
  let text = String(value);
  for (let digits = 15; text.length > 16; digits--) {
    text = String(Number(value.toPrecision(digits)));
  }
  return text;
}

/** The points of ContourData. */
function pointsOf(contourData: unknown): Point3[] {
  const values = asArray<unknown>(contourData).map(Number);
  const points: Point3[] = [];
  for (let i = 0; i + 2 < values.length; i += 3) {
    points.push([values[i], values[i + 1], values[i + 2]]);
  }
  return points;
}

const sameColor = (a?: number[], b?: number[]) =>
  !!a && !!b && [0, 1, 2].every(i => Math.round(Number(a[i])) === Math.round(Number(b[i])));

const rgbOf = (color?: number[]) =>
  color?.length >= 3 ? color.slice(0, 3).map(value => Math.round(Number(value))) : undefined;

/** The key of an image reference: its SOP instance and frames. */
const referenceKey = (reference: DicomItem) =>
  `${uidOf(reference.ReferencedSOPInstanceUID)}\u0000${asArray(
    reference.ReferencedFrameNumber
  ).join('\\')}`;

/**
 * Whether every point of a contour lies on the image it names, within half
 * the slice thickness: the image it is drawn on. Unknown when the image or
 * its plane is not known.
 */
function liesOnImage(points: Point3[], plane: ImagePlane | undefined): boolean | undefined {
  const position = plane?.imagePositionPatient?.map(Number);
  const orientation = plane?.imageOrientationPatient?.map(Number);
  const row = plane?.rowCosines?.map(Number) ?? orientation?.slice(0, 3);
  const column = plane?.columnCosines?.map(Number) ?? orientation?.slice(3, 6);
  if (position?.length !== 3 || row?.length !== 3 || column?.length !== 3) {
    return undefined;
  }
  const normal = [
    row[1] * column[2] - row[2] * column[1],
    row[2] * column[0] - row[0] * column[2],
    row[0] * column[1] - row[1] * column[0],
  ];
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  if (!length) {
    return undefined;
  }
  const tolerance = Math.max(0.01, (Number(plane.sliceThickness) || 0) / 2);
  return points.every(
    point =>
      Math.abs(
        ((point[0] - position[0]) * normal[0] +
          (point[1] - position[1]) * normal[1] +
          (point[2] - position[2]) * normal[2]) /
          length
      ) <= tolerance
  );
}

type Plan = {
  segmentIndex: number;
  segment: SegmentLike;
  provenance?: RTROIProvenance;
  /** The segment is the ROI it was loaded as, not a duplicate of it. */
  owner: boolean;
  number?: number;
};

/**
 * Writes the provenance of a loaded RTSTRUCT into the dataset that
 * Cornerstone's writer made of the segmentation (see the module comment).
 * Changes the dataset in place.
 *
 * @param dataset - the naturalized RTSTRUCT that the writer made
 * @param segmentation - the segmentation it was made of, with the segment
 *   colors it was written with
 * @returns the warnings for the user: what the save left out
 * @throws for an ROI with a hole that also has carried contours, which one ROI
 *   cannot hold (PS3.3 C.8.8.6.1)
 */
export function applyRTStructProvenance(
  dataset: DicomItem,
  segmentation: RTStructSegmentation,
  context: RTStructExportContext
): { warnings: string[] } {
  const warnings: string[] = [];
  const writtenROIs = new Map<number, DicomItem>();
  const writtenContours = new Map<number, DicomItem>();
  const writtenObservations = new Map<number, DicomItem>();
  asArray(dataset.StructureSetROISequence).forEach(item =>
    writtenROIs.set(Number(item.ROINumber), item)
  );
  asArray(dataset.ROIContourSequence).forEach(item =>
    writtenContours.set(Number(item.ReferencedROINumber), item)
  );
  asArray(dataset.RTROIObservationsSequence).forEach(item =>
    writtenObservations.set(Number(item.ReferencedROINumber), item)
  );
  const structureSet = readStructureSetProvenance(segmentation);
  const frameOfReferenceUID =
    uidOf(dataset.FrameOfReferenceUID) ??
    uidOf([...writtenROIs.values()][0]?.ReferencedFrameOfReferenceUID) ??
    segmentation.source?.FrameOfReferenceUID;

  // The segments, as the panel lists them.
  const order = [
    ...new Set(
      (segmentation.segmentOrder?.length
        ? segmentation.segmentOrder
        : Object.keys(segmentation.segments)
            .map(Number)
            .sort((a, b) => a - b)
      ).filter(index => index > 0 && segmentation.segments[index])
    ),
  ];
  const plans: Plan[] = order.map(segmentIndex => {
    const segment = segmentation.segments[segmentIndex];
    const provenance = readROIProvenance(segment);
    return { segmentIndex, segment, provenance, owner: provenance?.segmentIndex === segmentIndex };
  });

  // ROI numbers: a loaded ROI keeps its own; a new ROI takes its segment
  // index unless an ROI of the loaded set had that number.
  const taken = new Set<number>(structureSet?.ROINumbers ?? []);
  const used = new Set<number>();
  for (const plan of plans) {
    if (plan.owner && !used.has(plan.provenance.ROINumber)) {
      plan.number = plan.provenance.ROINumber;
      used.add(plan.number);
      taken.add(plan.number);
    } else {
      plan.owner = false;
    }
  }
  let nextNumber = Math.max(0, ...taken, ...used, ...order) + 1;
  for (const plan of plans) {
    if (plan.number === undefined) {
      plan.number =
        taken.has(plan.segmentIndex) || used.has(plan.segmentIndex)
          ? nextNumber++
          : plan.segmentIndex;
      used.add(plan.number);
    }
  }
  const owners = plans
    .filter(plan => plan.owner)
    .sort((a, b) => a.provenance.position - b.provenance.position);
  const ordered = [...owners, ...plans.filter(plan => !plan.owner)];

  const ownedObservationNumbers = new Set<number>();
  owners.forEach(({ provenance }) =>
    provenance.observations.forEach(observation => {
      const number = integerOf(observation.ObservationNumber);
      if (number !== undefined) {
        ownedObservationNumbers.add(number);
      }
    })
  );
  let nextObservation = Math.max(0, ...ownedObservationNumbers) + 1;
  const ownedROINumbers = new Set(owners.map(plan => plan.number));

  let unplacedContours = 0;
  const structureSetROIs: DicomItem[] = [];
  const roiContours: DicomItem[] = [];
  const observations: DicomItem[] = [];

  for (const plan of ordered) {
    const { segmentIndex, segment, provenance, owner, number } = plan;
    const label = segment.label ?? '';
    const writtenContour = writtenContours.get(segmentIndex);
    const color = rgbOf(writtenContour?.ROIDisplayColor as number[]) ??
      rgbOf(segment.color) ?? [0, 0, 0];

    // Contours: unchanged ones as stored, in file order; then the others.
    const { changed: geometryChanged, takeContour } = compareWithImport(
      provenance,
      context.linesOf(segmentIndex)
    );
    const kept: { index: number; item: DicomItem; writtenType: string }[] = [];
    const fresh: DicomItem[] = [];
    for (const item of asArray(writtenContour?.ContourSequence)) {
      const points = pointsOf(item.ContourData);
      const type = String(item.ContourGeometricType ?? '');
      const references = asArray(item.ContourImageSequence);
      const imageId = references.length === 1 ? context.imageIdOf(references[0]) : undefined;
      const match = takeContour(points, type !== 'OPEN_PLANAR', imageId);
      if (match) {
        const { ContourImageSequence: _written, ...rest } = item;
        kept.push({
          index: match.index,
          item: { ...rest, ...copyProvenance(match.attributes) },
          writtenType: type,
        });
        continue;
      }
      if (imageId && liesOnImage(points, context.planeOf(imageId)) === false) {
        // The image that Cornerstone holds the contour on is not the one it lies on.
        delete item.ContourImageSequence;
        unplacedContours++;
      }
      fresh.push(item);
    }
    const carried = (provenance?.carriedContours ?? []).map(({ index, item }) => {
      const copy = copyProvenance(item);
      copy.ContourData = asArray<number>(copy.ContourData).map(value =>
        decimalString(Number(value))
      );
      return { index, item: copy };
    });
    if (geometryChanged || fresh.length || carried.length) {
      kept.forEach(({ item, writtenType }) => (item.ContourGeometricType = writtenType));
    }
    // CLOSEDPLANAR_XOR is now the type of an ROI with a hole only. Cornerstone's writer
    // refuses the same for the contours that it has (`normalizeContourTypes`).
    if (
      carried.length &&
      [...kept.map(({ item }) => item), ...fresh].some(
        item => item.ContourGeometricType === 'CLOSEDPLANAR_XOR'
      )
    ) {
      throw new Error(
        wasImportedWithHole(provenance)
          ? 'Nothing was saved. The conflict is in the RTSTRUCT file that was opened: its structure ' +
            `"${label}" has a hole, and also markers or open lines, which the viewer does not ` +
            'show. DICOM does not allow both in one structure, and Undo does not correct the ' +
            'file. Your edits stay open, unsaved. Ask the source of the file for a corrected one.'
          : `The structure "${label}" was not saved. It has a hole, and it also has markers or open ` +
            'lines, which the viewer does not show. DICOM does not allow both in one structure. ' +
            'Undo or fill the hole, or draw the contour with the hole in a new structure.'
      );
    }
    const preserved = [...kept, ...carried]
      .sort((a, b) => a.index - b.index)
      .map(({ item }) => item);
    const numbersOf = (items: DicomItem[]) =>
      items.map(item => integerOf(item.ContourNumber)).filter(value => value !== undefined);
    // An attachment names a stored contour that is still there: none, when no such contour has a number.
    const contourNumbers = new Set(numbersOf(preserved));
    for (const item of preserved) {
      if (item.AttachedContours !== undefined) {
        const attached = asArray(item.AttachedContours).filter(value =>
          contourNumbers.has(integerOf(value))
        );
        if (attached.length) {
          item.AttachedContours = attached;
        } else {
          delete item.AttachedContours;
        }
      }
    }
    // Above every stored number, a removed one included. An ROI stored without numbers gets none.
    const storedNumbers = numbersOf([
      ...(provenance?.contours ?? []).map(({ attributes }) => attributes),
      ...(provenance?.carriedContours ?? []).map(({ item }) => item),
    ]);
    if (storedNumbers.length) {
      let nextContour = Math.max(...storedNumbers) + 1;
      for (const item of fresh) {
        item.ContourNumber = nextContour++;
      }
    }
    const contourSequence = [...preserved, ...fresh];

    // StructureSetROISequence
    const structureSetROI: DicomItem = {
      ...(writtenROIs.get(segmentIndex) ?? { ROIGenerationAlgorithm: 'MANUAL' }),
    };
    if (provenance) {
      const restored = copyProvenance(provenance.structureSetROI);
      if (!('ROIDescription' in restored)) {
        // The writer repeats the name as the description.
        delete structureSetROI.ROIDescription;
      }
      Object.assign(structureSetROI, restored);
      if (geometryChanged) {
        delete structureSetROI.ROIVolume;
        delete structureSetROI.ROIDateTime;
        if (String(structureSetROI.ROIGenerationAlgorithm ?? '').toUpperCase() === 'AUTOMATIC') {
          structureSetROI.ROIGenerationAlgorithm = 'SEMIAUTOMATIC';
        }
      }
    }
    structureSetROI.ROINumber = number;
    structureSetROI.ROIName =
      provenance && owner && label === provenance.label ? (provenance.ROIName ?? label) : label;
    if (!structureSetROI.ReferencedFrameOfReferenceUID && frameOfReferenceUID) {
      structureSetROI.ReferencedFrameOfReferenceUID = frameOfReferenceUID;
    }
    structureSetROIs.push(structureSetROI);

    // ROIContourSequence
    const roiContour: DicomItem = {
      ...(provenance ? copyProvenance(provenance.roiContour) : {}),
      ReferencedROINumber: number,
      ROIDisplayColor: color,
    };
    if (
      roiContour.RecommendedDisplayCIELabValue !== undefined &&
      !sameColor(provenance?.color, color)
    ) {
      roiContour.RecommendedDisplayCIELabValue = dcmjs.data.Colors.rgb2DICOMLAB(
        color.map(value => value / 255)
      ).map(value => Math.round(value));
    }
    if (contourSequence.length) {
      roiContour.ContourSequence = contourSequence;
    }
    roiContours.push(roiContour);

    // RTROIObservationsSequence
    const roiObservations: DicomItem[] = provenance
      ? provenance.observations.map(observation => copyProvenance(observation))
      : [
          {
            RTROIInterpretedType: 'ORGAN',
            ROIInterpreter: '',
            ...(writtenObservations.get(segmentIndex) ?? {}),
          },
        ];
    for (const observation of roiObservations) {
      if (!owner || integerOf(observation.ObservationNumber) === undefined) {
        observation.ObservationNumber = nextObservation++;
      }
      observation.ReferencedROINumber = number;
    }
    observations.push(...roiObservations);
  }

  // Relations name loaded ROIs and observations; keep those still written.
  const observationNumbers = new Set(observations.map(item => integerOf(item.ObservationNumber)));
  for (const observation of observations) {
    pruneSequence(observation, 'RTRelatedROISequence', item =>
      ownedROINumbers.has(integerOf(item.ReferencedROINumber))
    );
    pruneSequence(
      observation,
      'RelatedRTROIObservationsSequence',
      item =>
        ownedObservationNumbers.has(integerOf(item.ObservationNumber)) &&
        observationNumbers.has(integerOf(item.ObservationNumber))
    );
  }

  dataset.StructureSetROISequence = structureSetROIs;
  dataset.ROIContourSequence = roiContours;
  dataset.RTROIObservationsSequence = observations;
  writeImageReferences(dataset, roiContours, structureSet?.ReferencedFrameOfReferenceSequence);

  if (unplacedContours) {
    warnings.push(
      unplacedContours === 1
        ? '1 edited or new contour is saved without an image reference, because it does not ' +
            'lie on the image it is shown on.'
        : `${unplacedContours} edited or new contours are saved without image references, ` +
            'because they do not lie on the images they are shown on.'
    );
  }
  return { warnings };
}

function pruneSequence(item: DicomItem, key: string, keep: (entry: DicomItem) => boolean) {
  if (item[key] === undefined) {
    return;
  }
  const kept = asArray(item[key]).filter(keep);
  if (kept.length) {
    item[key] = kept;
  } else {
    delete item[key];
  }
}

/**
 * The images that the structure set names: the ReferencedFrameOfReferenceSequence
 * of the loaded set with the images of the written contours added, and a
 * ReferencedSeriesSequence of exactly the images that the contours name.
 */
function writeImageReferences(
  dataset: DicomItem,
  roiContours: DicomItem[],
  loaded: DicomItem[] | undefined
) {
  // The series of each SOP instance, from what the writer and the loaded set name.
  const seriesOf = new Map<string, string>();
  for (const series of asArray(dataset.ReferencedSeriesSequence)) {
    const seriesUID = uidOf(series.SeriesInstanceUID);
    for (const instance of asArray(series.ReferencedInstanceSequence)) {
      const sop = uidOf(instance.ReferencedSOPInstanceUID);
      if (seriesUID && sop) {
        seriesOf.set(sop, seriesUID);
      }
    }
  }
  const frames = loaded
    ? copyProvenance(loaded)
    : asArray(dataset.ReferencedFrameOfReferenceSequence);
  const listed = new Set<string>();
  for (const frame of frames) {
    for (const study of asArray(frame.RTReferencedStudySequence)) {
      for (const series of asArray(study.RTReferencedSeriesSequence)) {
        const seriesUID = uidOf(series.SeriesInstanceUID);
        for (const image of asArray(series.ContourImageSequence)) {
          const sop = uidOf(image.ReferencedSOPInstanceUID);
          if (sop && seriesUID && !seriesOf.has(sop)) {
            seriesOf.set(sop, seriesUID);
          }
          listed.add(referenceKey(image));
        }
      }
    }
  }
  // The frames of reference that the writer names and the loaded set does not.
  for (const frame of asArray(dataset.ReferencedFrameOfReferenceSequence)) {
    const uid = uidOf(frame.FrameOfReferenceUID);
    if (uid && !frames.some(item => uidOf(item.FrameOfReferenceUID) === uid)) {
      frames.push(frame);
    }
  }

  const references = new Map<string, DicomItem>();
  for (const roiContour of roiContours) {
    for (const contour of asArray(roiContour.ContourSequence)) {
      for (const image of asArray(contour.ContourImageSequence)) {
        if (uidOf(image.ReferencedSOPInstanceUID)) {
          references.set(referenceKey(image), image);
        }
      }
    }
  }

  if (loaded) {
    // A new contour's image joins its series in the loaded set's list.
    const frameUID = uidOf(dataset.FrameOfReferenceUID);
    const frame = frames.find(item => uidOf(item.FrameOfReferenceUID) === frameUID) ?? frames[0];
    for (const [key, image] of references) {
      const seriesUID = seriesOf.get(uidOf(image.ReferencedSOPInstanceUID));
      if (listed.has(key) || !frame || !seriesUID) {
        continue;
      }
      const studies = asArray(frame.RTReferencedStudySequence);
      let study = studies.find(item =>
        asArray(item.RTReferencedSeriesSequence).some(
          series => uidOf(series.SeriesInstanceUID) === seriesUID
        )
      );
      if (!study) {
        study =
          studies.find(
            item => uidOf(item.ReferencedSOPInstanceUID) === uidOf(dataset.StudyInstanceUID)
          ) ??
          ({
            ReferencedSOPClassUID: '1.2.840.10008.3.1.2.3.1',
            ReferencedSOPInstanceUID: uidOf(dataset.StudyInstanceUID),
            RTReferencedSeriesSequence: [],
          } as DicomItem);
        if (!studies.includes(study)) {
          studies.push(study);
        }
      }
      frame.RTReferencedStudySequence = studies;
      const seriesList = asArray(study.RTReferencedSeriesSequence);
      let series = seriesList.find(item => uidOf(item.SeriesInstanceUID) === seriesUID);
      if (!series) {
        series = { SeriesInstanceUID: seriesUID, ContourImageSequence: [] };
        seriesList.push(series);
      }
      study.RTReferencedSeriesSequence = seriesList;
      series.ContourImageSequence = [...asArray(series.ContourImageSequence), { ...image }];
      listed.add(key);
    }
  }
  dataset.ReferencedFrameOfReferenceSequence = frames;

  // ReferencedSeriesSequence: the images the contours name, by series.
  const bySeries = new Map<string, DicomItem[]>();
  const seen = new Set<string>();
  for (const image of references.values()) {
    const sop = uidOf(image.ReferencedSOPInstanceUID);
    const seriesUID = seriesOf.get(sop);
    if (!seriesUID || seen.has(sop)) {
      continue;
    }
    seen.add(sop);
    const instances = bySeries.get(seriesUID) ?? [];
    instances.push({
      ...(image.ReferencedSOPClassUID
        ? { ReferencedSOPClassUID: image.ReferencedSOPClassUID }
        : {}),
      ReferencedSOPInstanceUID: sop,
    });
    bySeries.set(seriesUID, instances);
  }
  if (bySeries.size) {
    dataset.ReferencedSeriesSequence = [...bySeries].map(([SeriesInstanceUID, instances]) => ({
      SeriesInstanceUID,
      ReferencedInstanceSequence: instances,
    }));
  } else {
    delete dataset.ReferencedSeriesSequence;
  }
}
