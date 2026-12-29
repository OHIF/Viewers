import { derivedDisplaySets } from '@ohif/core';
import getMicroscopySource from './dicomWebClient';

/** Fetch and decode the ANN data once, independently of slide activation. */
export default async function loadAnnotation({
  microscopyService,
  displaySet,
  extensionManager,
  servicesManager,
  signal,
}) {
  const { client } = getMicroscopySource({ extensionManager, servicesManager, displaySet });
  const [module, instances] = await Promise.all([
    microscopyService.importDicomMicroscopyViewer(),
    client.retrieveSeriesMetadata({
      studyInstanceUID: displaySet.StudyInstanceUID,
      seriesInstanceUID: displaySet.SeriesInstanceUID,
    }),
  ]);
  derivedDisplaySets.throwIfAborted(signal);
  const groups = instances
    .filter(instance => instance['00080018']?.Value?.[0] === displaySet.SOPInstanceUID)
    .map(metadata => new module.metadata.MicroscopyBulkSimpleAnnotations({ metadata }));
  if (!groups.length) {
    throw new Error('The server returned no matching microscopy annotation instances.');
  }
  return { groups };
}
