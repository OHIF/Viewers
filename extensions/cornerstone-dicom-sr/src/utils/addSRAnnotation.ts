import { type Types, annotation, display } from '@cornerstonejs/tools';
import { metaData, utilities, type Types as CoreTypes } from '@cornerstonejs/core';
import getRenderableData from './getRenderableData';
import toolNames from '../tools/toolNames';

/** SR tracking IDs can be repeated by a later revision. Share the stored
 * shapes between views of this instance only, independently of acceptance. */
export default function addSRAnnotation({
  measurement,
  imageId = undefined,
  frameNumber = undefined,
  displaySet,
  report,
}) {
  const collectionId = report.instance.SOPInstanceUID;
  const { TrackingUniqueIdentifier, coords } = measurement;
  const annotationUID = JSON.stringify([
    'SR',
    collectionId,
    TrackingUniqueIdentifier ?? report.measurements.indexOf(measurement),
  ]);
  const { ValueType: valueType, GraphicType: graphicType } = coords[0];
  const renderableData = coords.reduce((acc, coord) => {
    const points = getRenderableData({ ...coord, imageId });
    if (points?.length) (acc[coord.GraphicType] ??= []).push(points);
    return acc;
  }, {});
  const points = renderableData[graphicType]?.[0];
  if (!points) return;
  const reference: CoreTypes.ViewReference = {
    FrameOfReferenceUID:
      valueType === 'SCOORD3D'
        ? coords[0].ReferencedFrameOfReferenceSequence
        : (metaData.get('imagePlaneModule', imageId)?.frameOfReferenceUID ??
          displaySet.FrameOfReferenceUID),
    referencedImageId: imageId,
  };
  if (valueType === 'SCOORD3D') {
    utilities.updatePlaneRestriction(points, reference);
    reference.cameraFocalPoint = points[0];
  }
  measurement.viewReference = reference;
  measurement.annotationUID = annotationUID;
  if (annotation.state.getAnnotation(annotationUID)?.collectionId === collectionId) return;
  const record: Types.Annotation = {
    annotationUID,
    highlighted: false,
    invalidated: false,
    metadata: {
      ...reference,
      toolName: toolNames.DICOMSRDisplay,
      valueType,
      graphicType,
      displaySetInstanceUID: displaySet.displaySetInstanceUID,
    },
    data: {
      label: measurement.labels?.[0]?.value,
      displayText: measurement.displayText,
      handles: { textBox: measurement.textBox ?? {}, points },
      cachedStats: {},
      frameNumber,
      renderableData,
      TrackingUniqueIdentifier,
      labels: measurement.labels,
    },
  };
  annotation.state.addAnnotation(record, { collectionId, readOnly: true });
  display.setStyle({ collectionId }, { lineDash: '4,4' });
}
