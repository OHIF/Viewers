import {
  volumeLoader,
  cornerstoneStreamingImageVolumeLoader,
  cornerstoneStreamingDynamicImageVolumeLoader,
} from '@cornerstonejs/core';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import {
  classes,
  DicomMetadataStore,
  errorHandler,
  getDisplaySetDataSource,
  utils,
} from '@ohif/core';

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
      Math.max((navigator.hardwareConcurrency || 2) - 1, 1),
      appConfig.maxNumberOfWebWorkers || 3
    ),
    beforeSend: (_xhr, imageId) => {
      // For a merged source, use the same server's transfer syntax policy
      // that supplied the series metadata. Thumbnails may have no series yet.
      const uids = imageId && classes.MetadataProvider.getUIDsFromImageID(imageId);
      const series =
        uids?.StudyInstanceUID && uids.SeriesInstanceUID
          ? DicomMetadataStore.getSeries(uids.StudyInstanceUID, uids.SeriesInstanceUID)
          : undefined;
      const dataSourceName = series?.dataSourceName;
      const source = getDisplaySetDataSource({ dataSourceName }, extensionManager);
      if (dataSourceName && !source) {
        return {};
      }
      const config = source?.getConfig?.() ?? {};
      const accept = utils.generateAcceptHeader(
        config.acceptHeader,
        config.requestTransferSyntaxUID,
        config.omitQuotationForMultipartRequest
      );
      return {
        Accept: Array.isArray(accept) ? accept.join(', ') : accept,
        ...userAuthenticationService.getAuthorizationHeader(),
      };
    },
    errorInterceptor: error => {
      errorHandler.getHTTPErrorHandler()?.(error);
    },
  });
}

export function destroy() {
  console.debug('Destroying WADO Image Loader');
}
