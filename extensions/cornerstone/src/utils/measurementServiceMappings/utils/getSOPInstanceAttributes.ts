import { metaData } from '@cornerstonejs/core';

export type SOPInstanceAttributes = {
  SOPInstanceUID?: string;
  SeriesInstanceUID?: string;
  StudyInstanceUID?: string;
  frameNumber?: number;
  Modality?: string;
};

/** The DICOM instance and frame behind this exact image, when available. */
export default function getSOPInstanceAttributes(imageId?: string): SOPInstanceAttributes {
  const instance = imageId && metaData.get('instance', imageId);
  if (!instance) {
    return {};
  }
  return {
    SOPInstanceUID: instance.SOPInstanceUID,
    SeriesInstanceUID: instance.SeriesInstanceUID,
    StudyInstanceUID: instance.StudyInstanceUID,
    frameNumber: Number(instance.frameNumber ?? 1),
    Modality: instance.Modality,
  };
}
