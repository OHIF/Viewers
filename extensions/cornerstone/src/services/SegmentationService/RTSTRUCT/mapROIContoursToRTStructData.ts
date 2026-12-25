// The color table has one entry per segment index, so indices must stay small.
const MAX_SEGMENT_INDEX = 65535;

/**
 * Maps a DICOM RT Struct ROI Contour to a RTStruct data that can be used
 * in Segmentation Service
 *
 * @param structureSet - A DICOM RT Struct ROI Contour
 * @param rtDisplaySetUID - A CornerstoneTools DisplaySet UID
 * @returns An array of object that includes data, id, segmentIndex, color
 * and geometry Id
 */
export function mapROIContoursToRTStructData(structureSet: unknown, rtDisplaySetUID: unknown) {
  // Segment index 0 is the background, so an ROI numbered 0 shifts every ROI up by one.
  const offset = structureSet.ROIContours.some(({ ROINumber }) => ROINumber === 0) ? 1 : 0;
  // ROI numbers can be any integer. Above the limit, number the segments by their order.
  const useOrder = structureSet.ROIContours.some(
    ({ ROINumber }) => ROINumber + offset > MAX_SEGMENT_INDEX
  );

  return structureSet.ROIContours.map(
    ({ contourPoints, ROINumber, ROIName, colorArray, ROIGroup }, index) => {
      const data = contourPoints.map(({ points, ...rest }) => {
        const newPoints = points.map(({ x, y, z }) => {
          return [x, y, z];
        });

        return {
          ...rest,
          points: newPoints,
        };
      });

      const id = ROIName || ROINumber;
      const segmentIndex = useOrder ? index + 1 : ROINumber + offset;

      return {
        data,
        id,
        segmentIndex,
        color: colorArray,
        group: ROIGroup,
        geometryId: `${rtDisplaySetUID}:${id}:segmentIndex-${segmentIndex}`,
      };
    }
  );
}
