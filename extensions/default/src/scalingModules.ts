import { calculateSUVScalingFactors } from '@cornerstonejs/calculate-suv';
import { toFiniteFirst } from '@cornerstonejs/utils';
import { DicomMetadataStore, classes } from '@ohif/core';

import getPTImageIdInstanceMetadata from './getPTImageIdInstanceMetadata';

type SeriesEvent = { StudyInstanceUID: string; SeriesInstanceUID: string };

function setScale(imageId: string, scaling: object): void {
  if (imageId) {
    classes.MetadataProvider.addCustomMetadata(imageId, 'scalingModule', scaling, {
      allFrames: true,
    });
  }
}

/** Publish a consistent set of modules before any pane starts decoding the series. */
export function updateScalingModules({ StudyInstanceUID, SeriesInstanceUID }: SeriesEvent): void {
  const instances = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID)?.instances;
  const modality = instances?.[0]?.Modality;
  if (modality === 'RTDOSE') {
    for (const instance of instances) {
      setScale(instance.imageId, {
        DoseGridScaling: toFiniteFirst(instance.DoseGridScaling),
        DoseSummation: instance.DoseSummationType ?? instance.DoseSummation,
        DoseType: instance.DoseType,
        DoseUnit: instance.DoseUnits ?? instance.DoseUnit,
      });
    }
  } else if (modality === 'PT') {
    const ids = instances.map(instance => instance.imageId);
    const modules = petScales(ids);
    // An explicit empty module also prevents the lower-priority provider from
    // calculating SUV for just the valid instances of a rejected series.
    ids.forEach((id, index) => setScale(id, modules?.[index] ?? {}));
  }
}

function petScales(imageIds: string[]) {
  try {
    const metadata = imageIds.map(getPTImageIdInstanceMetadata);
    // calculate-suv applies decay to scan start. It does not implement an
    // administration-time or uncorrected series (DICOM PS3.3 C.8.9.1.1.5).
    if (metadata.some(instance => instance.DecayCorrection !== 'START')) {
      throw new Error('SUV calculation requires START decay correction');
    }
    const scales = calculateSUVScalingFactors(metadata);
    if (
      scales.length !== imageIds.length ||
      scales.some(({ suvbw }) => !Number.isFinite(suvbw) || suvbw <= 0)
    ) {
      throw new Error('Invalid SUV scale');
    }
    // Only SUVbw includes the unit conversion for GML and Philips CNTS.
    return metadata[0].Units === 'BQML' ? scales : scales.map(({ suvbw }) => ({ suvbw }));
  } catch (error) {
    console.warn('PET series will use its original units. SUV conversion unavailable.', error);
  }
}
