import { getDisplaySetDataSource } from '@ohif/core';
import i18n from '@ohif/i18n';
import { utilities as csUtils, Enums as csEnums } from '@cornerstonejs/core';
import { utilities as csMetadataUtilities } from '@cornerstonejs/metadata';
import dcmjs from 'dcmjs';
import { dicomWebUtils } from '@ohif/extension-default';
import { buildEcgModule } from './utils/ecgMetadata';

const { MetadataModules } = csEnums;
const { denaturalizeDataset } = dcmjs.data.DicomMetaDictionary;
// NOTE: access transferDenaturalizedDataset / fixMultiValueKeys lazily (at call
// time) rather than destructuring here. This module and @ohif/extension-default
// form a circular import, so dicomWebUtils can be undefined at module-eval time
// depending on bundler eval order; a top-level destructure then throws and
// crashes app boot.

const SOP_CLASS_UIDS = {
  VL_WHOLE_SLIDE_MICROSCOPY_IMAGE_STORAGE: '1.2.840.10008.5.1.4.1.1.77.1.6',
};

const SOPClassHandlerId =
  '@ohif/extension-cornerstone.sopClassHandlerModule.DicomMicroscopySopClassHandler';

/**
 * Adds the whole slide fields to a display set that a split rule with the
 * `wholeSlide` handler made, from all of its instances (the levels of the
 * image pyramid), and registers the DICOMweb client of the slide. The default
 * rules make one display set for each slide series; a level that arrives
 * later extends it, and the fields follow.
 *
 * The Cornerstone whole slide viewport mounts the display set by its id: it
 * reads its `imageIds` and the `WADO_WEB_CLIENT` of the first one.
 * DisplaySetService registers the display set in `displaySetRegistry` with
 * these fields, again when it grows, and removes the registration with the
 * display set or at the end of the session; this handler does not register it.
 */
export function extendWholeSlideDisplaySet(displaySet, { extensionManager }) {
  const dataSource = getDisplaySetDataSource(displaySet, extensionManager);
  const { instances } = displaySet;
  const instance = instances[0];

  let singleFrameInstance = instance;
  let currentFrames = +singleFrameInstance.NumberOfFrames || 1;
  for (const instanceI of instances) {
    const framesI = +instanceI.NumberOfFrames || 1;
    if (framesI < currentFrames) {
      singleFrameInstance = instanceI;
      currentFrames = framesI;
    }
  }

  const {
    FrameOfReferenceUID,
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
    plugin: 'microscopy',
    Modality: 'SM',
    viewportType: csEnums.ViewportType.WHOLE_SLIDE,
    altImageText: 'Microscopy',
    SOPInstanceUID,
    SeriesInstanceUID,
    StudyInstanceUID,
    FrameOfReferenceUID,
    SOPClassHandlerId,
    SOPClassUID,
    SeriesDescription: SeriesDescription || 'Microscopy Data',
    // Map ContentDate/Time to SeriesTime for series list sorting.
    SeriesDate: ContentDate,
    SeriesTime: ContentTime,
    SeriesNumber,
    firstInstance: singleFrameInstance, // top level instance in the image Pyramid
    instance,
    numImageFrames: 0,
    numInstances: 1,
    imageIds: instances.map(instance => instance.imageId),
    getThumbnailSrc: dataSource?.retrieve.getGetThumbnailSrc?.(
      singleFrameInstance,
      singleFrameInstance.imageId
    ),
    label: SeriesDescription || `${i18n.t('Series')} ${SeriesNumber} - ${i18n.t('SM')}`,
  });
  // The microscopy viewer directly accesses the metadata already loaded, and
  // uses the DICOMweb client library directly for loading, so it has to be
  // provided here.
  const dicomWebClient = dataSource?.retrieve.getWadoDicomWebClient?.(instance);
  const instanceMap = new Map();
  instances.forEach(instance => instanceMap.set(instance.imageId, instance));
  if (dicomWebClient) {
    const webClient = Object.create(dicomWebClient);
    // This replaces just the dicom web metadata call with one which retrieves
    // internally.
    webClient.getDICOMwebMetadata = getDICOMwebMetadata.bind(
      null,
      instanceMap,
      FrameOfReferenceUID
    );

    csUtils.genericMetadataProvider.addRaw(displaySet.imageIds[0], {
      type: MetadataModules.WADO_WEB_CLIENT,
      metadata: webClient,
    });
  } else {
    // Might have some other way of getting the data in the future or internally?
    // throw new Error('Unable to provide a DICOMWeb client library, microscopy will fail to view');
  }
}

/**
 * This method provides access to the internal DICOMweb metadata, used to avoid
 * refetching the DICOMweb data.  It gets assigned as a member function to the
 * dicom web client.
 */
function getDICOMwebMetadata(instanceMap, frameOfReferenceUID, imageId) {
  const instance = instanceMap.get(imageId);
  if (!instance) {
    throw new Error('This image does not belong to the slide.');
  }
  return dicomWebUtils.transferDenaturalizedDataset(
    // Some pyramids encode different frames across levels. Normalize only
    // the viewer's copy. The catalog needs the original ids for ANN and SR.
    denaturalizeDataset(
      dicomWebUtils.fixMultiValueKeys({
        ...instance,
        FrameOfReferenceUID: frameOfReferenceUID ?? instance.FrameOfReferenceUID,
      })
    )
  );
}

export function getDicomMicroscopySopClassHandler() {
  return {
    name: 'DicomMicroscopySopClassHandler',
    sopClassUids: [SOP_CLASS_UIDS.VL_WHOLE_SLIDE_MICROSCOPY_IMAGE_STORAGE],
    handlerNames: ['wholeSlide'],
    extendDisplaySet: extendWholeSlideDisplaySet,
  };
}

/**
 * DICOM Waveform SOP Class UIDs for ECG / cardiac electrophysiology.
 * Reference: https://dicom.nema.org/medical/dicom/current/output/chtml/part04/sect_B.5.html
 */
const ECG_SOP_CLASS_UIDS = {
  TWELVE_LEAD_ECG_WAVEFORM_STORAGE: '1.2.840.10008.5.1.4.1.1.9.1.1',
  GENERAL_ECG_WAVEFORM_STORAGE: '1.2.840.10008.5.1.4.1.1.9.1.2',
  AMBULATORY_ECG_WAVEFORM_STORAGE: '1.2.840.10008.5.1.4.1.1.9.1.3',
  HEMODYNAMIC_WAVEFORM_STORAGE: '1.2.840.10008.5.1.4.1.1.9.2.1',
  CARDIAC_ELECTROPHYSIOLOGY_WAVEFORM_STORAGE: '1.2.840.10008.5.1.4.1.1.9.3.1',
};

const ecgSopClassUids = Object.values(ECG_SOP_CLASS_UIDS);

const DicomEcgSOPClassHandlerId =
  '@ohif/extension-cornerstone.sopClassHandlerModule.DicomEcgSopClassHandler';

/**
 * The ECG fields of a display set that shows `instance`, and the registration
 * of its ECG metadata.
 */
function getEcgFields(instance, servicesManager) {
  const { userAuthenticationService } = servicesManager.services;
  const { Modality, SOPInstanceUID } = instance;
  const { SeriesDescription, SeriesNumber, SeriesDate } = instance;
  const { SOPClassUID } = instance;
  const imageId = instance.imageId;

  // Register ECG metadata in the OHIF metadata provider so that
  // Cornerstone's ECGViewport can retrieve it via metaData.get('ecgModule', imageId).
  if (imageId) {
    const ecgModule = buildEcgModule(instance, userAuthenticationService);
    if (ecgModule) {
      csUtils.genericMetadataProvider.addRaw(imageId, {
        type: MetadataModules.ECG,
        metadata: ecgModule,
      });
      // The time and mV region, so measurement tools report physical units
      const calibration = csMetadataUtilities.buildEcgCalibrationFromInstance(instance);
      if (calibration) {
        csUtils.genericMetadataProvider.addRaw(imageId, {
          type: MetadataModules.CALIBRATION,
          metadata: calibration,
        });
      }
    }
  }

  return {
    Modality,
    SeriesDescription,
    SeriesNumber,
    SeriesDate,
    SOPInstanceUID,
    SOPClassHandlerId: DicomEcgSOPClassHandlerId,
    SOPClassUID,
    referencedImages: null,
    measurements: null,
    viewportType: csEnums.ViewportType.ECG,
    instance,
    thumbnailSrc: null,
    isDerivedDisplaySet: false,
    isLoaded: false,
    sopClassUids: ecgSopClassUids,
    numImageFrames: 0,
    numInstances: 1,
    imageId,
    imageIds: imageId ? [imageId] : [],
    supportsWindowLevel: false,
    label: SeriesDescription || 'ECG',
  };
}

/**
 * Adds the ECG fields to a display set that a split rule with the `ecg`
 * handler made. The default rules make one display set for each waveform
 * instance, which shows its first instance.
 *
 * The Cornerstone ECG viewport mounts the display set by its id: it reads its
 * `imageId`, and the waveform that the `ecgModule` of that image id gives.
 * DisplaySetService registers the display set in `displaySetRegistry` with
 * these fields, and removes the registration with the display set or at the
 * end of the session; this handler does not register it.
 */
export function extendEcgDisplaySet(displaySet, { servicesManager }) {
  Object.assign(displaySet, getEcgFields(displaySet.instances[0], servicesManager));
}

export function getDicomEcgSopClassHandler() {
  return {
    name: 'DicomEcgSopClassHandler',
    sopClassUids: ecgSopClassUids,
    handlerNames: ['ecg'],
    extendDisplaySet: extendEcgDisplaySet,
  };
}

export function getSopClassHandlerModule() {
  return [getDicomMicroscopySopClassHandler(), getDicomEcgSopClassHandler()];
}
