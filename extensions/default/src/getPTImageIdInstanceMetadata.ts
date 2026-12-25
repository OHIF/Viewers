import OHIF, { utils } from '@ohif/core';
import {
  asArrayFirst,
  asMultiValueArray,
  getPrivateTagValue,
  toFiniteNumber,
} from '@cornerstonejs/utils';

import type { InstanceMetadata, PhilipsPETPrivateGroup } from '@cornerstonejs/calculate-suv';

const metadataProvider = OHIF.classes.MetadataProvider;

export default function getPTImageIdInstanceMetadata(imageId: string): InstanceMetadata {
  const dicomMetaData = metadataProvider.get('instance', imageId);

  if (!dicomMetaData) {
    throw new Error('dicom metadata are required');
  }

  const radiopharmaceuticalInfo = firstSequenceItem(
    dicomMetaData.RadiopharmaceuticalInformationSequence
  );
  // calculate-suv divides by both, so a zero would give an infinite SUV factor.
  const radionuclideHalfLife = coercePositive(radiopharmaceuticalInfo?.RadionuclideHalfLife);
  const radionuclideTotalDose = coercePositive(radiopharmaceuticalInfo?.RadionuclideTotalDose);
  const radiopharmaceuticalStartDateTime = readText(
    radiopharmaceuticalInfo?.RadiopharmaceuticalStartDateTime
  );
  const radiopharmaceuticalStartTime = readText(
    radiopharmaceuticalInfo?.RadiopharmaceuticalStartTime
  );

  if (
    dicomMetaData.SeriesDate === undefined ||
    dicomMetaData.SeriesTime === undefined ||
    dicomMetaData.CorrectedImage === undefined ||
    dicomMetaData.Units === undefined ||
    !radiopharmaceuticalInfo ||
    radionuclideHalfLife === undefined ||
    radionuclideTotalDose === undefined ||
    dicomMetaData.DecayCorrection === undefined ||
    dicomMetaData.AcquisitionDate === undefined ||
    dicomMetaData.AcquisitionTime === undefined ||
    (radiopharmaceuticalStartDateTime === undefined && radiopharmaceuticalStartTime === undefined)
  ) {
    throw new Error('required metadata are missing');
  }

  if (dicomMetaData.Units === 'GML' && dicomMetaData.SUVType && dicomMetaData.SUVType !== 'BW') {
    throw new Error('The stored SUV is not normalized by body weight');
  }

  const patientWeight = coercePositive(dicomMetaData.PatientWeight);
  if (patientWeight === undefined) {
    console.warn('PatientWeight missing from PT instance metadata');
  }

  const instanceMetadata: InstanceMetadata = {
    // A DICOMweb source can write the values as one backslash-joined value.
    CorrectedImage: asMultiValueArray(dicomMetaData.CorrectedImage),
    Units: dicomMetaData.Units,
    RadionuclideHalfLife: radionuclideHalfLife,
    RadionuclideTotalDose: radionuclideTotalDose,
    RadiopharmaceuticalStartDateTime: radiopharmaceuticalStartDateTime,
    RadiopharmaceuticalStartTime: radiopharmaceuticalStartTime,
    DecayCorrection: dicomMetaData.DecayCorrection,
    PatientWeight: patientWeight,
    SeriesDate: dicomMetaData.SeriesDate,
    SeriesTime: dicomMetaData.SeriesTime,
    AcquisitionDate: dicomMetaData.AcquisitionDate,
    AcquisitionTime: dicomMetaData.AcquisitionTime,
  };

  // Only finite numbers; see readPhilipsFactor.
  const suvScaleFactor = readPhilipsFactor(dicomMetaData, 0x00);
  const activityConcentrationScaleFactor = readPhilipsFactor(dicomMetaData, 0x09);
  if (suvScaleFactor !== undefined || activityConcentrationScaleFactor !== undefined) {
    const philipsPETPrivateGroup: PhilipsPETPrivateGroup = {
      SUVScaleFactor: suvScaleFactor,
      ActivityConcentrationScaleFactor: activityConcentrationScaleFactor,
    };
    instanceMetadata.PhilipsPETPrivateGroup = philipsPETPrivateGroup;
  }

  const gePostInjectionDateTime = readGEPostInjectionDateTime(dicomMetaData);
  if (gePostInjectionDateTime !== undefined) {
    instanceMetadata.GEPrivatePostInjectionDateTime = gePostInjectionDateTime;
  }

  const frameReferenceTime = coerceNumber(dicomMetaData.FrameReferenceTime);
  if (frameReferenceTime !== undefined) {
    instanceMetadata.FrameReferenceTime = frameReferenceTime;
  }

  const actualFrameDuration = coerceNumber(dicomMetaData.ActualFrameDuration);
  if (actualFrameDuration !== undefined) {
    instanceMetadata.ActualFrameDuration = actualFrameDuration;
  }

  const patientSex = readPatientSex(dicomMetaData.PatientSex);
  if (patientSex !== undefined) {
    instanceMetadata.PatientSex = patientSex;
  }

  // calculate-suv divides by the size for the SUL factors, so a zero (an
  // unknown size in some data) would give an infinite factor.
  const patientSize = coercePositive(dicomMetaData.PatientSize);
  if (patientSize !== undefined) {
    instanceMetadata.PatientSize = patientSize;
  }

  return instanceMetadata;
}

export { getPTImageIdInstanceMetadata };

/**
 * Reads a factor of the Philips PET private group (7053,xxEE), creator
 * `Philips PET Private Group`: element 0x00 is the SUV Scale Factor, and 0x09
 * the Activity Concentration Scale Factor. `getPrivateTagValue` reads the dcmjs
 * 1.0 block, which survives the copy of a multi-frame instance
 * (`combineFrameInstance`), and the hex-key form. dcmjs 1.0 gives the value as a
 * list. An Implicit VR file has no VR for the private element, so dcmjs gives
 * its DS value as bytes (VR UN), which `utils.decodeNumericBulkData` reads.
 * `utils.resolveBulkDataTags` resolves a bulk data value during ingestion; a
 * value that is still an object gives `undefined`.
 */
function readPhilipsFactor(instance: object, element: number): number | undefined {
  const value = asArrayFirst(
    getPrivateTagValue(instance, 0x7053, 'Philips PET Private Group', element)
  );
  return coerceNumber(value) ?? utils.decodeNumericBulkData(value);
}

/**
 * Reads the GE post-injection date time (0009,xx0D), creator `GEMS_PETD_01`,
 * in any private block. An Implicit VR file gives the value as bytes
 * (`[ArrayBuffer]`), which this reads as Latin-1 text; a DICOMweb server can
 * give `{ BulkDataURI }`, which gives `undefined`. Returns the trimmed DT string
 * only when calculate-suv can parse it: YYYYMMDDHH[MM[SS[.F{1,6}]]], with no UTC
 * offset, because the calculate-suv `parseTM` does not read an offset. Otherwise
 * `undefined`, so calculate-suv falls back to the acquisition time.
 */
function readGEPostInjectionDateTime(instance: object): string | undefined {
  const raw = asArrayFirst(getPrivateTagValue(instance, 0x0009, 'GEMS_PETD_01', 0x0d));
  const value =
    // A tag check, because `instanceof ArrayBuffer` fails for a buffer of another realm.
    ArrayBuffer.isView(raw) || Object.prototype.toString.call(raw) === '[object ArrayBuffer]'
      ? new TextDecoder('latin1').decode(raw as ArrayBuffer).replace(/\0/g, '')
      : raw;
  if (typeof value !== 'string') {
    return undefined;
  }
  const dateTime = value.trim();
  return /^\d{10}(\d{2}(\d{2}(\.\d{1,6})?)?)?$/.test(dateTime) ? dateTime : undefined;
}

/**
 * Coerces a naturalized DICOM value into a finite number, or returns undefined.
 *
 * Only a number or a numeric string is read. An empty value - null, which dcmjs
 * gives for an element with no value, or an empty string, which a cleared SUV
 * panel field gives - is missing, not 0. An object value - such as an
 * unresolved bulkdata reference `{ BulkDataURI }` or an array - becomes
 * undefined. This is the final backstop ensuring such a value can never reach
 * calculate-suv (which treats it as truthy and silently corrupts the SUV
 * factors). Bulkdata is meant to be resolved upstream during ingestion (see
 * utils.resolveBulkDataTags); this guard catches anything that slips through.
 */
function coerceNumber(value: unknown): number | undefined {
  return typeof value === 'number' || typeof value === 'string' ? toFiniteNumber(value) : undefined;
}

/** Coerces a value that is only meaningful above zero, such as a dose or a size. */
function coercePositive(value: unknown): number | undefined {
  const n = coerceNumber(value);
  return n !== undefined && n > 0 ? n : undefined;
}

/** Reads a DA, TM or DT value as a trimmed string; an empty value is undefined. */
function readText(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || undefined;
}

/**
 * calculate-suv computes the lean body mass (SUL) factors for M and F only, and
 * throws on any other Patient Sex when Patient Size is present, which loses the
 * SUV of the whole series. DICOM also allows O, and the SUV panel takes any
 * text, so any other value is missing: the SUV bw and bsa factors remain. An
 * empty value (a cleared SUV panel field) is missing too.
 */
function readPatientSex(value: unknown): 'M' | 'F' | undefined {
  const sex = readText(value);
  return sex === 'M' || sex === 'F' ? sex : undefined;
}

/**
 * Returns the first item of a DICOM sequence: dcmjs gives a sequence of one item
 * as that item and a longer one as a list, and an SUV panel edit writes a plain
 * object.
 */
function firstSequenceItem(sequence: unknown): Record<string, unknown> | undefined {
  const item: unknown = Array.isArray(sequence) ? sequence[0] : sequence;
  return isRecord(item) ? item : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
