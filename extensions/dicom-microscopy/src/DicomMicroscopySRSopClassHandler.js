import loadSR from './utils/loadSR';
import toArray from './utils/toArray';
import DCM_CODE_VALUES from './utils/dcmCodeValues';
import { configureSlideOverlay } from './utils/getSourceDisplaySet';

const SOP_CLASS_UIDS = {
  COMPREHENSIVE_3D_SR: '1.2.840.10008.5.1.4.1.1.88.34',
};

const SOPClassHandlerId =
  '@ohif/extension-dicom-microscopy.sopClassHandlerModule.DicomMicroscopySRSopClassHandler';

const UNSUPPORTED_HANDLER_ID =
  '@ohif/extension-default.sopClassHandlerModule.not-supported-display-sets-handler';

/**
 * The `extendDisplaySet` of the `structuredReport` handler name. The handler
 * shows only Comprehensive 3D SR; another SR class gets the fields of the
 * unsupported display set. A structured report display set holds one SOP
 * instance, and shows that instance.
 */
function _extendDisplaySet(displaySet, options) {
  if (displaySet.instances?.[0]?.SOPClassUID !== SOP_CLASS_UIDS.COMPREHENSIVE_3D_SR) {
    options.extensionManager
      .getModuleEntry(UNSUPPORTED_HANDLER_ID)
      ?.extendDisplaySet?.(displaySet, options);
    return;
  }
  _applyFields(displaySet, options);
}

function _getReferencedFrameOfReferenceUID(naturalizedDataset) {
  const { ContentSequence } = naturalizedDataset;

  const imagingMeasurementsContentItem = toArray(ContentSequence).find(
    ci => ci?.ConceptNameCodeSequence?.CodeValue === DCM_CODE_VALUES.IMAGING_MEASUREMENTS
  );

  const firstMeasurementGroupContentItem = toArray(
    imagingMeasurementsContentItem?.ContentSequence
  ).find(ci => ci?.ConceptNameCodeSequence?.CodeValue === DCM_CODE_VALUES.MEASUREMENT_GROUP);

  const imageRegionContentItem = toArray(firstMeasurementGroupContentItem?.ContentSequence).find(
    ci => ci?.ConceptNameCodeSequence?.CodeValue === DCM_CODE_VALUES.IMAGE_REGION
  );

  return imageRegionContentItem?.ReferencedFrameOfReferenceUID;
}

/**
 * Adds the microscopy SR fields to `displaySet`, and a `load` that prepares the
 * regions of the report in its source frame of reference.
 */
function _applyFields(displaySet, { servicesManager }) {
  const { displaySetService, microscopyService } = servicesManager.services;

  // The report this display set shows: each stored report is a display set.
  const [instance] = displaySet.instances;
  const ReferencedFrameOfReferenceUID = _getReferencedFrameOfReferenceUID(instance);

  const {
    SeriesDescription,
    ContentDate,
    ContentTime,
    SeriesNumber,
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID,
    SOPClassUID,
  } = instance;

  Object.assign(displaySet, {
    isOverlayDisplaySet: true,
    plugin: 'microscopy',
    Modality: 'SR',
    altImageText: 'Microscopy SR',
    SOPInstanceUID,
    SeriesInstanceUID,
    StudyInstanceUID,
    ReferencedFrameOfReferenceUID,
    SOPClassHandlerId,
    SOPClassUID,
    SeriesDescription,
    // Map the content date/time to the series date/time, these are only used for filtering.
    SeriesDate: ContentDate,
    SeriesTime: ContentTime,
    SeriesNumber,
    instance,
    isDerived: true,
  });

  configureSlideOverlay(displaySet, displaySetService, slide =>
    loadSR(microscopyService, displaySet, slide)
  );
}

export default function getDicomMicroscopySRSopClassHandler() {
  return {
    name: 'DicomMicroscopySRSopClassHandler',
    sopClassUids: [SOP_CLASS_UIDS.COMPREHENSIVE_3D_SR],
    handlerNames: ['structuredReport'],
    extendDisplaySet: _extendDisplaySet,
  };
}
