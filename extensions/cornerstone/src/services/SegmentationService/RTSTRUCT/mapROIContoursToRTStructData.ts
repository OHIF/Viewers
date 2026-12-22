import type { ImageReference } from './contourImageReferences';
import {
  CORNERSTONE_CONTOUR_TYPES,
  asArray,
  contourKey,
  copyDicomAttributes,
  type DicomItem,
  type RTCarriedContour,
  type RTContourProvenance,
  type RTROIProvenance,
} from './rtStructProvenance';

type RTPoint = { x: number; y: number; z: number };

/** A contour of a loaded ROI, in file order. */
export type RTLoadedContour = {
  points: RTPoint[];
  /** ContourGeometricType. */
  type: string;
  numberOfPoints?: number;
  /** Its ContourImageSequence items. */
  images?: ImageReference[];
  /** Its ContourSequence item as stored; read, never changed. */
  item?: DicomItem;
};

/** The parts of a loaded RT Structure Set that the contour import reads. */
export type RTStructureSet = {
  ROIContours: {
    /** ROI Number (3006,0022) as stored: an integer, possibly 0. */
    ROINumber: number;
    ROIName?: string;
    colorArray?: number[];
    ROIGroup?: string;
    /** Every contour of the ROI, in file order. */
    contourPoints: RTLoadedContour[];
    /** Its StructureSetROISequence, ROIContourSequence and RTROIObservationsSequence items as stored. */
    structureSetROI?: DicomItem;
    roiContour?: DicomItem;
    observations?: DicomItem[];
  }[];
};

export type RTStructData = {
  /** The contours that Cornerstone holds, as its contour set reads them. */
  data: {
    points: [number, number, number][];
    type: string;
    referencedImageId?: string;
  }[];
  id: string | number;
  segmentIndex: number;
  color?: number[];
  group?: string;
  geometryId: string;
  /** What the RTSTRUCT says of the ROI, kept with its segment. */
  provenance: RTROIProvenance;
};

type MapOptions = {
  /** The image id of a ContourImageSequence item, when it names one image in the viewer. */
  imageIdOf?: (reference: ImageReference) => string | undefined;
  /** The SOP instance of the RTSTRUCT. */
  SOPInstanceUID?: string;
};

/**
 * The segment index of each ROI: its ROI Number when that is a positive
 * integer that no earlier ROI took, else the next index above every ROI
 * Number. ROI Number 0 is valid DICOM; segment index 0 is not a segment.
 */
function assignSegmentIndices(numbers: number[]): number[] {
  const taken = new Set<number>();
  const valid = numbers.map(number => {
    const ok = Number.isSafeInteger(number) && number > 0 && !taken.has(number);
    if (ok) {
      taken.add(number);
    }
    return ok;
  });
  let next = Math.max(0, ...taken) + 1;
  return numbers.map((number, index) => (valid[index] ? number : next++));
}

/**
 * Maps the ROIs of a DICOM RT Structure Set to the contour data, segment
 * index, color, geometry id and provenance of each segment, in file order
 * (the provenance keeps that order for a save).
 *
 * - A contour names its image when its ContourImageSequence names exactly
 *   one image of the viewer; others are placed by Cornerstone.
 * - A POINT or OPEN_NONPLANAR contour (or another type Cornerstone has not)
 *   is not given to Cornerstone, which would close it: it is carried in the
 *   provenance and written back as it was.
 * - An ROI without contours is a segment without contours.
 *
 * @param structureSet - The loaded RT Structure Set
 * @param rtDisplaySetUID - The displaySetInstanceUID of the RTSTRUCT
 */
export function mapROIContoursToRTStructData(
  structureSet: RTStructureSet,
  rtDisplaySetUID: string,
  { imageIdOf, SOPInstanceUID }: MapOptions = {}
): RTStructData[] {
  const segmentIndices = assignSegmentIndices(
    structureSet.ROIContours.map(roi => Number(roi.ROINumber))
  );
  return structureSet.ROIContours.map((roi, roiPosition) => {
    const { ROINumber, ROIName, colorArray, ROIGroup } = roi;
    const segmentIndex = segmentIndices[roiPosition];
    const data: RTStructData['data'] = [];
    const contours: RTContourProvenance[] = [];
    const carriedContours: RTCarriedContour[] = [];

    roi.contourPoints.forEach(({ points, type, images, item }, index) => {
      const coordinates = points.map(({ x, y, z }) => [x, y, z] as [number, number, number]);
      if (!CORNERSTONE_CONTOUR_TYPES.has(type)) {
        carriedContours.push({
          index,
          item: {
            ...copyDicomAttributes(item, ['ContourData', 'NumberOfContourPoints']),
            ContourGeometricType: type,
            NumberOfContourPoints: coordinates.length,
            ContourData: coordinates.flat(),
          },
        });
        return;
      }
      const references = asArray<ImageReference>(images);
      const referencedImageId =
        references.length === 1 && imageIdOf ? imageIdOf(references[0]) : undefined;
      data.push({
        points: coordinates,
        type,
        ...(referencedImageId ? { referencedImageId } : {}),
      });
      contours.push({
        index,
        key: contourKey(coordinates, type !== 'OPEN_PLANAR'),
        attributes: {
          ...copyDicomAttributes(item, ['ContourData', 'NumberOfContourPoints']),
          ContourGeometricType: type,
        },
      });
    });

    const id = ROIName || ROINumber;
    const color = colorArray?.length ? [...colorArray] : undefined;
    return {
      data,
      id,
      segmentIndex,
      color,
      group: ROIGroup,
      geometryId: `${rtDisplaySetUID}:${id}:segmentIndex-${segmentIndex}`,
      provenance: {
        SOPInstanceUID,
        segmentIndex,
        ROINumber: Number(ROINumber),
        position: roiPosition,
        // As stored, which can be empty (read as null or ''): the loader names an ROI without one.
        ROIName:
          roi.structureSetROI && 'ROIName' in roi.structureSetROI
            ? String(roi.structureSetROI.ROIName ?? '')
            : undefined,
        label: String(id),
        color,
        structureSetROI: copyDicomAttributes(roi.structureSetROI, ['ROINumber', 'ROIName']),
        roiContour: copyDicomAttributes(roi.roiContour, [
          'ReferencedROINumber',
          'ROIDisplayColor',
          'ContourSequence',
        ]),
        observations: asArray(roi.observations).map(observation =>
          copyDicomAttributes(observation)
        ),
        contours,
        carriedContours,
      },
    };
  });
}
