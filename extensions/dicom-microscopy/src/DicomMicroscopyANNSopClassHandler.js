import loadAnnotation from './utils/loadAnnotation';
import { configureSlideOverlay } from './utils/getSourceDisplaySet';

const SOP_CLASS_UIDS = {
  MICROSCOPY_BULK_SIMPLE_ANNOTATION: '1.2.840.10008.5.1.4.1.1.91.1',
};

const SOPClassHandlerId =
  '@ohif/extension-dicom-microscopy.sopClassHandlerModule.DicomMicroscopyANNSopClassHandler';

/**
 * The `extendDisplaySet` of the `bulkAnnotation` handler name: one display set
 * for each annotation series, which shows its most recent instance. A later
 * instance of the series extends it, and the fields follow.
 */
function _applyFields(displaySet, { servicesManager, extensionManager }) {
  const { instances } = displaySet;
  const { displaySetService, microscopyService } = servicesManager.services;

  // Sort instances by date/time in ascending order (oldest first)
  const sortedInstances = [...instances].sort((a, b) => {
    const dateA = `${a.ContentDate}${a.ContentTime}`;
    const dateB = `${b.ContentDate}${b.ContentTime}`;
    return dateA.localeCompare(dateB);
  });

  // Get the most recent instance (last in the sorted array)
  const instance = sortedInstances[sortedInstances.length - 1];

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
    Modality: 'ANN',
    thumbnailSrc: null,
    altImageText: 'Microscopy Annotation',
    SOPInstanceUID,
    SeriesInstanceUID,
    StudyInstanceUID,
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

  configureSlideOverlay(displaySet, displaySetService, (_slide, signal) =>
    loadAnnotation({ microscopyService, displaySet, extensionManager, servicesManager, signal })
  );
}

export default function getDicomMicroscopyANNSopClassHandler() {
  return {
    name: 'DicomMicroscopyANNSopClassHandler',
    sopClassUids: [SOP_CLASS_UIDS.MICROSCOPY_BULK_SIMPLE_ANNOTATION],
    handlerNames: ['bulkAnnotation'],
    extendDisplaySet: _applyFields,
  };
}
