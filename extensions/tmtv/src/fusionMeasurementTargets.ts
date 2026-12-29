import { measurementTargetFilters } from '@cornerstonejs/tools';

/** Report SUV from the PET layer of a fusion, whose source is CT. */
export const fusionPETMeasurementTargets = {
  targetsFilter: measurementTargetFilters.firstPixelData,
  targetPredicate: measurementTargetFilters.forModality('PT'),
};
