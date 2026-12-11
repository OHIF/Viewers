import { volumeLoader } from '@cornerstonejs/core';
import {
  cornerstoneStreamingImageVolumeLoader,
  cornerstoneStreamingDynamicImageVolumeLoader,
} from '@cornerstonejs/core/loaders';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import { classes, DicomMetadataStore, errorHandler, utils } from '@ohif/core';

const { registerVolumeLoader } = volumeLoader;

export default function initWADOImageLoader(
  userAuthenticationService,
  appConfig,
  extensionManager
) {
  registerVolumeLoader('cornerstoneStreamingImageVolume', cornerstoneStreamingImageVolumeLoader);

  registerVolumeLoader(
    'cornerstoneStreamingDynamicImageVolume',
    cornerstoneStreamingDynamicImageVolumeLoader
  );

  dicomImageLoader.init({
    maxWebWorkers: Math.min(
      Math.max(navigator.hardwareConcurrency - 1, 1),
      appConfig.maxNumberOfWebWorkers
    ),
    beforeSend: function (xhr, imageIdOrUrl) {
      //TODO should be removed in the future and request emitted by DicomWebDataSource
      const sourceConfig = extensionManager.getActiveDataSource()?.[0].getConfig() ?? {};
      const headers = getImageAuthorizationHeader(
        imageIdOrUrl,
        sourceConfig,
        userAuthenticationService
      );
      const acceptHeader = utils.generateAcceptHeader(
        sourceConfig.acceptHeader,
        sourceConfig.requestTransferSyntaxUID,
        sourceConfig.omitQuotationForMultipartRequest
      );

      const xhrRequestHeaders = {
        Accept: acceptHeader,
      };

      if (headers) {
        Object.assign(xhrRequestHeaders, headers);
      }

      return xhrRequestHeaders;
    },
    errorInterceptor: error => {
      errorHandler.getHTTPErrorHandler(error);
    },
  });
}

/**
 * Gets the authorization header of an image request. The image loader gives the image ID of the
 * image, or the URL of a streamed WADO-RS request. The data source of the instance gives the
 * header with its own settings. For an image without such an instance, the settings of the
 * active data source decide.
 */
function getImageAuthorizationHeader(imageIdOrUrl, sourceConfig, userAuthenticationService) {
  const request = { url: imageIdOrUrl, kind: 'frame' };
  const instance = getImageInstance(imageIdOrUrl);
  if (typeof instance?.getAuthorizationHeader === 'function') {
    const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = instance;
    return instance.getAuthorizationHeader({
      ...request,
      StudyInstanceUID,
      SeriesInstanceUID,
      SOPInstanceUID,
    });
  }
  return userAuthenticationService.getAuthorizationHeader({
    ...request,
    dataSourceConfig: sourceConfig,
  });
}

/**
 * Gets the instance of an image request from the metadata store.
 */
function getImageInstance(imageIdOrUrl) {
  if (typeof imageIdOrUrl !== 'string') {
    return undefined;
  }
  // The URL of a streamed WADO-RS request is its image ID without the scheme.
  const imageId = /^(https?:\/\/|\/)/i.test(imageIdOrUrl) ? `wadors:${imageIdOrUrl}` : imageIdOrUrl;
  try {
    const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } =
      classes.MetadataProvider.getUIDsFromImageID(imageId) ?? {};
    return DicomMetadataStore.getInstance(StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID);
  } catch {
    return undefined;
  }
}

export function destroy() {
  console.debug('Destroying WADO Image Loader');
}
