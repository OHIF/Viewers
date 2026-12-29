import { errorHandler, DicomMetadataStore, getDisplaySetDataSource, ohifLog } from '@ohif/core';
import { StaticWadoClient } from '@ohif/extension-default';

const log = ohifLog.getLogger('extensionDicomMicroscopy', 'dicomWebClient');

/**
 * Give the slide viewer its own client. Its tile requests and metadata must
 * use the same source, even if the active data source merges several servers.
 */
export default function getMicroscopySource({
  extensionManager,
  servicesManager,
  displaySet,
}: {
  extensionManager: AppTypes.ExtensionManager;
  servicesManager: AppTypes.ServicesManager;
  displaySet: AppTypes.DisplaySet;
}) {
  const dataSource = getDisplaySetDataSource(displaySet, extensionManager);
  const name = displaySet.dataSourceName || extensionManager.activeDataSourceName;
  if (!dataSource) {
    throw new Error(`Microscopy data source "${name}" is unavailable`);
  }
  const definition = extensionManager.getDataSourceDefinition?.(name);
  const local = name === 'dicomlocal' || definition?.namespace?.endsWith('.dicomlocal');
  const config = { ...definition?.configuration, ...dataSource.getConfig?.() };
  const { wadoRoot, staticWado, singlepart } = config;
  if (!local && !wadoRoot) {
    throw new Error(`Microscopy data source "${name}" has no WADO endpoint`);
  }
  const { userAuthenticationService } = servicesManager.services;

  const wadoConfig = {
    url: wadoRoot || '/dicomlocal',
    staticWado,
    singlepart,
    headers: local ? undefined : userAuthenticationService.getAuthorizationHeader(),
    errorInterceptor: errorHandler.getHTTPErrorHandler(),
  };

  const client = new StaticWadoClient(wadoConfig);
  client.wadoURL = wadoConfig.url;

  if (local) {
    /**
     * For local data source, override the retrieveInstanceFrames() method of the
     * dicomweb-client to retrieve image data from memory cached metadata.
     * Other methods of the client doesn't matter, as we are feeding the DMV
     * with the series metadata already.
     *
     * @param {Object} options
     * @param {String} options.studyInstanceUID - Study Instance UID
     * @param {String} options.seriesInstanceUID - Series Instance UID
     * @param {String} options.sopInstanceUID - SOP Instance UID
     * @param {String} options.frameNumbers - One-based indices of Frame Items
     * @param {Object} [options.queryParams] - HTTP query parameters
     * @returns {ArrayBuffer[]} Rendered Frame Items as byte arrays
     */
    //
    client.retrieveInstanceFrames = async options => {
      if (!('studyInstanceUID' in options)) {
        throw new Error('Study Instance UID is required for retrieval of instance frames');
      }
      if (!('seriesInstanceUID' in options)) {
        throw new Error('Series Instance UID is required for retrieval of instance frames');
      }
      if (!('sopInstanceUID' in options)) {
        throw new Error('SOP Instance UID is required for retrieval of instance frames');
      }
      if (!('frameNumbers' in options)) {
        throw new Error('frame numbers are required for retrieval of instance frames');
      }
      log.debug(
        `retrieve frames ${options.frameNumbers.toString()} of instance ${options.sopInstanceUID}`
      );

      const instance = DicomMetadataStore.getInstance(
        options.studyInstanceUID,
        options.seriesInstanceUID,
        options.sopInstanceUID
      );

      const frameNumbers = Array.isArray(options.frameNumbers)
        ? options.frameNumbers
        : options.frameNumbers.split(',');

      // Return a copy: the viewer transfers the frame to its decode worker, which
      // detaches the ArrayBuffer. When PixelData is not an array, each requested
      // frame gets a copy of all of it.
      return frameNumbers.map(fr =>
        (Array.isArray(instance.PixelData)
          ? instance.PixelData[+fr - 1]
          : instance.PixelData
        ).slice(0)
      );
    };
  }

  return { client, config };
}
