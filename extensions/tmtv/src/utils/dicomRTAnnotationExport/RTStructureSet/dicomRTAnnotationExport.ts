import dcmjs from 'dcmjs';
import { classes } from '@ohif/core';
import { adaptersRT } from '@cornerstonejs/adapters';
import type { Types as ToolTypes } from '@cornerstonejs/tools';

const { datasetToBlob } = dcmjs.data;

/**
 * Downloads an RTSTRUCT with one ROI per threshold annotation (rectangle or
 * circle ROIs over a range of slices), in one frame of reference.
 */
export default function dicomRTAnnotationExport(annotations: ToolTypes.Annotation[]): void {
  const dataset = adaptersRT.Cornerstone3D.RTSS.generateRTSSFromAnnotations(annotations, {
    metadataProvider: {
      get: (type: string, imageId: string) => classes.MetadataProvider.get(type, imageId),
    },
  });
  const reportBlob = datasetToBlob(dataset);

  // Create a URL for the binary.
  const objectUrl = URL.createObjectURL(reportBlob);
  window.location.assign(objectUrl);
}
