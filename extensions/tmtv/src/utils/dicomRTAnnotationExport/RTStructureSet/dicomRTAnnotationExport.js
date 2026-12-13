import dcmjs from 'dcmjs';
import { utils } from '@ohif/core';
import { adaptersRT } from '@cornerstonejs/adapters';
import { version as adaptersVersion } from '@cornerstonejs/adapters/version';

export default function dicomRTAnnotationExport(annotations) {
  if (!annotations?.length) return false;

  const { date: StructureSetDate, time: StructureSetTime } = utils.getCurrentDicomDateTime();
  const dataset = adaptersRT.Cornerstone3D.RTSS.generateRTSSFromAnnotations(annotations, {
    StructureSetDate,
    StructureSetTime,
    StructureSetLabel: 'Thresholds',
    ...utils.getOhifWriterHeader('@cornerstonejs/adapters', 'CS3D', adaptersVersion),
  });

  utils.downloadBlob(dcmjs.data.datasetToBlob(dataset), { filename: 'thresholds.dcm' });
  return true;
}
