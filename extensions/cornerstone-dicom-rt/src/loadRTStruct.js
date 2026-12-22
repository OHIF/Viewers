import { derivedDisplaySets, getDisplaySetDataSource } from '@ohif/core';
import dcmjs from 'dcmjs';
import { asArray } from '@cornerstonejs/utils';

const { DicomMessage, DicomMetaDictionary } = dcmjs.data;
const dicomlab2RGB = dcmjs.data.Colors.dicomlab2RGB;

/** DICOM DS coordinates may be inline, base64 encoded or served separately. */
async function readContour(contour, instance, dataSource) {
  const { ContourData, NumberOfContourPoints, ContourImageSequence, ContourGeometricType } =
    contour;
  let values = ContourData;
  if (values?.BulkDataURI) {
    const bytes = await dataSource.retrieve.bulkDataURI({
      BulkDataURI: values.BulkDataURI,
      StudyInstanceUID: instance.StudyInstanceUID,
      SeriesInstanceUID: instance.SeriesInstanceUID,
      SOPInstanceUID: instance.SOPInstanceUID,
    });
    if (!bytes?.byteLength) {
      throw new Error('RTSTRUCT returned empty ContourData');
    }
    values = new TextDecoder().decode(bytes);
  } else if (values?.InlineBinary) {
    values = atob(values.InlineBinary);
  }

  if (typeof values === 'string') {
    values = values.split('\\');
  }
  const count = Number(NumberOfContourPoints);
  if (
    !Array.isArray(values) ||
    !Number.isInteger(count) ||
    count < 1 ||
    values.length !== count * 3
  ) {
    throw new Error('RTSTRUCT ContourData does not match NumberOfContourPoints');
  }
  const coordinates = values.map(value => {
    if (
      (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) ||
      !Number.isFinite(Number(value))
    ) {
      throw new Error('Invalid RTSTRUCT ContourData coordinate');
    }
    return Number(value);
  });
  const points = [];
  for (let i = 0; i < coordinates.length; i += 3) {
    points.push({ x: coordinates[i], y: coordinates[i + 1], z: coordinates[i + 2] });
  }
  const images = asArray(ContourImageSequence ?? []).filter(Boolean);
  return {
    points,
    type: Array.isArray(ContourGeometricType) ? ContourGeometricType[0] : ContourGeometricType,
    numberOfPoints: count,
    images,
    // The item as stored, for the provenance of the contour. Never changed.
    item: contour,
  };
}

/** An integer value of an IS attribute, which may be naturalized as a list. */
function integerOf(value) {
  const first = Array.isArray(value) ? value[0] : value;
  if (first === undefined || first === null || (typeof first === 'string' && !first.trim())) {
    return undefined;
  }
  const number = Number(first);
  return Number.isSafeInteger(number) ? number : undefined;
}

/**
 * The ROIs of a structure set, in file order: those of its
 * StructureSetROISequence, then those that only its ROIContourSequence
 * names, each with its items of the three sequences.
 *
 * @throws for an ROI Number that is not an integer, and for an ROI that two
 *   items of a sequence describe: which one holds is not known, so nothing
 *   is loaded rather than one of them dropped.
 */
function groupROIs(instance, what) {
  const byNumber = new Map();
  const rois = [];
  const roiOf = (value, attribute) => {
    const number = integerOf(value);
    if (number === undefined) {
      throw new Error(`${what} has the invalid ${attribute} ${String(value)}; it is not loaded.`);
    }
    return number;
  };
  const add = ROINumber => {
    const roi = { ROINumber, structureSetROI: undefined, roiContour: undefined, observations: [] };
    byNumber.set(ROINumber, roi);
    rois.push(roi);
    return roi;
  };

  for (const item of asArray(instance.StructureSetROISequence ?? [])) {
    const number = roiOf(item?.ROINumber, 'ROI Number');
    if (byNumber.has(number)) {
      throw new Error(`${what} has two ROIs numbered ${number}; it is not loaded.`);
    }
    add(number).structureSetROI = item;
  }
  for (const item of asArray(instance.ROIContourSequence ?? [])) {
    const number = roiOf(item?.ReferencedROINumber, 'Referenced ROI Number');
    let roi = byNumber.get(number);
    if (!roi) {
      console.warn(
        `RTSTRUCT: ROI ${number} has an ROI Contour item but no StructureSetROISequence item`
      );
      roi = add(number);
    }
    if (roi.roiContour) {
      throw new Error(`${what} has two ROI Contour items for ROI ${number}; it is not loaded.`);
    }
    roi.roiContour = item;
  }
  for (const item of asArray(instance.RTROIObservationsSequence ?? [])) {
    const roi = byNumber.get(integerOf(item?.ReferencedROINumber));
    if (roi) {
      roi.observations.push(item);
    } else {
      console.warn(
        `RTSTRUCT: observation ${String(item?.ObservationNumber)} names ROI ` +
          `${String(item?.ReferencedROINumber)}, which the structure set does not have`
      );
    }
  }
  return rois;
}

/** Fetches the RTSTRUCT as a Part 10 object and naturalizes it. */
const getRTStructInstance = async ({ dataSource, rtStructDisplaySet, signal }) => {
  const arrayBuffer = await derivedDisplaySets.retrievePart10(
    dataSource,
    rtStructDisplaySet.instance,
    signal
  );
  const dicomData = DicomMessage.readFile(arrayBuffer);
  const rtStructDataset = DicomMetaDictionary.naturalizeDataset(dicomData.dict);
  rtStructDataset._meta = DicomMetaDictionary.namifyDataset(dicomData.meta);
  return rtStructDataset;
};

/**
 * Loads the structure set of an RTSTRUCT: its ROIs with their contours,
 * colors and observations, and the SOP instances that its contours are drawn
 * on. It changes nothing on the display set or on the metadata.
 *
 * Every ROI is kept, in file order: an ROI without contours, an ROI numbered
 * 0 and the contours of any geometric type included. What the RTSTRUCT says
 * of each ROI and contour is passed on as read (`structureSetROI`,
 * `roiContour`, `observations`, each contour's `item` and `images`), for the
 * import to keep as provenance.
 *
 * @param {object} extensionManager - OHIF extension manager
 * @param {object} rtStructDisplaySet - the RTSTRUCT display set
 * @param {{ signal?: AbortSignal, dataSource?: object }} [options] - `signal`
 *   stops the load, which then rejects with its reason; `dataSource` defaults
 *   to the display set's
 * @returns the structure set:
 *   - StructureSetLabel, SeriesInstanceUID, frameOfReferenceUID
 *   - ROIContours: the ROIs, with their contours and metadata
 *   - ReferencedFrameOfReferenceSequence: as stored
 *   - ReferencedSOPInstanceUIDsSet: the SOP instances of the contour images
 * @throws for an invalid or repeated ROI number, and for invalid contour data
 */
export default async function loadRTStruct(
  extensionManager,
  rtStructDisplaySet,
  { signal, dataSource: givenDataSource } = {}
) {
  derivedDisplaySets.throwIfAborted(signal);
  const dataSource =
    givenDataSource ?? getDisplaySetDataSource(rtStructDisplaySet, extensionManager);
  const { bulkDataURI } = dataSource?.getConfig?.() || {};

  const instance =
    bulkDataURI?.enabled && rtStructDisplaySet.instance?.ROIContourSequence
      ? rtStructDisplaySet.instance
      : await getRTStructInstance({ dataSource, rtStructDisplaySet, signal });
  derivedDisplaySets.throwIfAborted(signal);

  const what = `The RTSTRUCT "${
    rtStructDisplaySet.SeriesDescription ||
    instance.SeriesDescription ||
    instance.SOPInstanceUID ||
    ''
  }"`;
  const rois = groupROIs(instance, what);

  const structureSet = {
    StructureSetLabel: instance.StructureSetLabel,
    SeriesInstanceUID: instance.SeriesInstanceUID,
    frameOfReferenceUID: asArray(instance.ReferencedFrameOfReferenceSequence ?? [])[0]
      ?.FrameOfReferenceUID,
    ReferencedFrameOfReferenceSequence: asArray(instance.ReferencedFrameOfReferenceSequence ?? []),
    ROIContours: [],
    visible: true,
    ReferencedSOPInstanceUIDsSet: new Set(),
  };

  // Keep each ROI's data together, including when bulk responses arrive out
  // of order. Never mutate metadata.
  const contours = await derivedDisplaySets.raceAbort(
    Promise.all(
      rois.map(roi =>
        Promise.all(
          asArray(roi.roiContour?.ContourSequence ?? []).map(item =>
            readContour(item, instance, dataSource)
          )
        )
      )
    ),
    signal
  );
  derivedDisplaySets.throwIfAborted(signal);

  rois.forEach((roi, index) => {
    for (const { images } of contours[index]) {
      for (const image of images) {
        const sop = Array.isArray(image.ReferencedSOPInstanceUID)
          ? image.ReferencedSOPInstanceUID[0]
          : image.ReferencedSOPInstanceUID;
        if (sop) {
          structureSet.ReferencedSOPInstanceUIDsSet.add(sop);
        }
      }
    }
    structureSet.ROIContours.push(roiContourData(roi, contours[index]));
  });
  return structureSet;
}

/** An ROI with its contours, its color and its observations. */
function roiContourData({ ROINumber, structureSetROI, roiContour, observations }, contourPoints) {
  const ROIContourData = {
    ROINumber,
    // ROI Name is type 2: an empty one reads as '' or null.
    ROIName: structureSetROI?.ROIName || `ROI ${ROINumber}`,
    ROIGenerationAlgorithm: structureSetROI?.ROIGenerationAlgorithm,
    ROIDescription: structureSetROI?.ROIDescription,
    contourPoints,
    visible: true,
    colorArray: [],
    structureSetROI,
    roiContour,
    observations,
  };

  _setROIContourDataColor(roiContour ?? {}, ROIContourData);

  const [RTROIObservations] = observations;
  if (RTROIObservations) {
    const { ObservationNumber, ROIObservationDescription, RTROIInterpretedType, ROIInterpreter } =
      RTROIObservations;
    ROIContourData.RTROIObservations = {
      ObservationNumber,
      ROIObservationDescription,
      RTROIInterpretedType,
      ROIInterpreter,
    };
  }
  return ROIContourData;
}

/** The ROIDisplayColor, else the RecommendedDisplayCIELabValue, as RGB from 0 to 255. */
function _setROIContourDataColor(ROIContour, ROIContourData) {
  let { ROIDisplayColor, RecommendedDisplayCIELabValue } = ROIContour;

  if (!ROIDisplayColor && RecommendedDisplayCIELabValue) {
    // dcmjs gives RGB from 0 to 1.
    ROIDisplayColor = dicomlab2RGB(asArray(RecommendedDisplayCIELabValue).map(Number)).map(value =>
      Math.round(value * 255)
    );
  }

  if (ROIDisplayColor) {
    ROIContourData.colorArray = asArray(ROIDisplayColor).map(Number);
  }
}
